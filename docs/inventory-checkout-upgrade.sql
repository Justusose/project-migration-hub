CREATE TABLE IF NOT EXISTS public.inventory_reservations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL,
 product_id text NOT NULL, variant_id text NOT NULL DEFAULT '', quantity integer NOT NULL CHECK(quantity > 0),
 status text NOT NULL DEFAULT 'held' CHECK(status IN ('held','confirmed','cancelled','expired')),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,order_id,product_id,variant_id)
);
GRANT SELECT ON public.inventory_reservations TO authenticated;
GRANT ALL ON public.inventory_reservations TO service_role;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_reservations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_reservations_owner ON public.inventory_reservations;
CREATE POLICY inventory_reservations_owner ON public.inventory_reservations FOR SELECT TO authenticated USING(user_id = auth.uid());
CREATE INDEX IF NOT EXISTS inventory_reservations_active ON public.inventory_reservations(user_id,product_id,variant_id,expires_at) WHERE status='held';
CREATE INDEX IF NOT EXISTS inventory_reservations_order ON public.inventory_reservations(user_id,order_id);
CREATE TABLE IF NOT EXISTS public.inventory_movements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reservation_id uuid REFERENCES public.inventory_reservations(id),
 user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL, product_id text NOT NULL, variant_id text NOT NULL DEFAULT '',
 quantity integer NOT NULL CHECK(quantity > 0), kind text NOT NULL CHECK(kind IN ('reserved','confirmed','cancelled','expired')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(reservation_id,kind)
);
GRANT SELECT ON public.inventory_movements TO authenticated;
GRANT SELECT,INSERT ON public.inventory_movements TO service_role;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_movements_owner ON public.inventory_movements;
CREATE POLICY inventory_movements_owner ON public.inventory_movements FOR SELECT TO authenticated USING(user_id=auth.uid());
CREATE INDEX IF NOT EXISTS inventory_movements_merchant ON public.inventory_movements(user_id,created_at);
CREATE OR REPLACE FUNCTION public.selliboo_inventory_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF (NEW.user_id,NEW.order_id,NEW.product_id,NEW.variant_id,NEW.quantity,NEW.expires_at) IS DISTINCT FROM (OLD.user_id,OLD.order_id,OLD.product_id,OLD.variant_id,OLD.quantity,OLD.expires_at) THEN RAISE EXCEPTION 'RESERVATION_IMMUTABLE'; END IF;
  IF OLD.status <> 'held' AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'RESERVATION_TERMINAL'; END IF;
  NEW.updated_at=now();
 END IF;
 IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
  INSERT INTO public.inventory_movements(reservation_id,user_id,order_id,product_id,variant_id,quantity,kind)
  VALUES(NEW.id,NEW.user_id,NEW.order_id,NEW.product_id,NEW.variant_id,NEW.quantity,CASE WHEN NEW.status='held' THEN 'reserved' ELSE NEW.status END);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_reservation_history ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_history BEFORE INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
-- History insertion needs the reservation to exist first.
DROP TRIGGER inventory_reservation_history ON public.inventory_reservations;
DROP TRIGGER IF EXISTS inventory_reservation_history ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_history AFTER INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
DROP TRIGGER IF EXISTS inventory_reservation_updated ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_updated BEFORE UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE FUNCTION public.selliboo_expire_inventory_reservations() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE n integer;
BEGIN
 UPDATE public.inventory_reservations SET status='expired' WHERE status='held' AND expires_at<=now();
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_reserve_checkout_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE line record; prod jsonb; variant jsonb; available integer; held bigint;
BEGIN
 IF jsonb_typeof(NEW.payload->'inventoryLines') IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.payload->'inventoryLines') x WHERE COALESCE((x->>'qty')::integer,0)<=0 OR COALESCE(x->>'productId','')='') THEN RAISE EXCEPTION 'INVALID_INVENTORY_QUANTITY'; END IF;
 FOR line IN SELECT x->>'productId' product_id,COALESCE(x->>'variantId','') variant_id,sum((x->>'qty')::integer) qty FROM jsonb_array_elements(NEW.payload->'inventoryLines') x GROUP BY 1,2 ORDER BY 1,2 LOOP
  SELECT payload INTO prod FROM public.tenant_catalog_products WHERE user_id=NEW.user_id AND product_id=line.product_id FOR UPDATE;
  IF NOT FOUND OR COALESCE((prod->>'available')::boolean,false)=false THEN RAISE EXCEPTION 'PRODUCT_UNAVAILABLE'; END IF;
  IF line.variant_id<>'' THEN
   SELECT x INTO variant FROM jsonb_array_elements(COALESCE(prod->'variants','[]')) x WHERE x->>'id'=line.variant_id AND COALESCE((x->>'available')::boolean,false);
   IF variant IS NULL THEN RAISE EXCEPTION 'VARIANT_UNAVAILABLE'; END IF;
   available=(variant->>'stockCount')::integer;
  ELSE available=(prod->>'stockCount')::integer; END IF;
  IF available IS NULL THEN RAISE EXCEPTION 'INVENTORY_NOT_TRACKED'; END IF;
  SELECT COALESCE(sum(quantity),0) INTO held FROM public.inventory_reservations WHERE user_id=NEW.user_id AND product_id=line.product_id AND variant_id=line.variant_id AND status='held' AND expires_at>now();
  IF available-held<line.qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
  INSERT INTO public.inventory_reservations(user_id,order_id,product_id,variant_id,quantity,expires_at)
  VALUES(NEW.user_id,NEW.id,line.product_id,line.variant_id,line.qty,now()+interval '30 minutes');
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS storefront_checkout_reserve ON public.storefront_pending_orders;
CREATE TRIGGER storefront_checkout_reserve AFTER INSERT ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_reserve_checkout_inventory();
CREATE OR REPLACE FUNCTION public.selliboo_finish_inventory(p_user_id uuid,p_order_id text,p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r record; prod jsonb; available integer; variants jsonb;
BEGIN
 IF p_outcome NOT IN ('confirmed','cancelled') THEN RAISE EXCEPTION 'INVALID_INVENTORY_OUTCOME'; END IF;
 -- Always lock products before reservations, in deterministic order.
 PERFORM 1 FROM public.tenant_catalog_products p WHERE p.user_id=p_user_id AND p.product_id IN(SELECT product_id FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id) ORDER BY p.product_id FOR UPDATE;
 FOR r IN SELECT * FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id ORDER BY product_id,variant_id FOR UPDATE LOOP
  IF r.status='confirmed' AND p_outcome='confirmed' THEN CONTINUE; END IF;
  IF p_outcome='cancelled' THEN
   IF r.status='held' THEN UPDATE public.inventory_reservations SET status='cancelled' WHERE id=r.id; END IF;
   CONTINUE;
  END IF;
  IF r.status<>'held' OR r.expires_at<=now() THEN RAISE EXCEPTION 'INVENTORY_RESERVATION_EXPIRED: payment needs merchant reconciliation'; END IF;
  -- Remove this hold before deducting so the inventory guard sees only other reservations.
  UPDATE public.inventory_reservations SET status='confirmed' WHERE id=r.id;
  SELECT payload INTO prod FROM public.tenant_catalog_products WHERE user_id=p_user_id AND product_id=r.product_id;
  IF r.variant_id='' THEN
   available=(prod->>'stockCount')::integer;
   IF available IS NULL OR available<r.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
   prod=jsonb_set(prod,'{stockCount}',to_jsonb(available-r.quantity));
  ELSE
   SELECT (x->>'stockCount')::integer INTO available FROM jsonb_array_elements(prod->'variants') x WHERE x->>'id'=r.variant_id;
   IF available IS NULL OR available<r.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
   SELECT jsonb_agg(CASE WHEN x->>'id'=r.variant_id THEN jsonb_set(x,'{stockCount}',to_jsonb(available-r.quantity)) ELSE x END ORDER BY ord) INTO variants FROM jsonb_array_elements(prod->'variants') WITH ORDINALITY v(x,ord);
   prod=jsonb_set(prod,'{variants}',variants);
  END IF;
  UPDATE public.tenant_catalog_products SET payload=prod,stock_qty=(prod->>'stockCount')::integer,updated_at=now() WHERE user_id=p_user_id AND product_id=r.product_id;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_payment_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.tx_key LIKE 'ref:%' THEN substring(NEW.tx_key from 5) END);
 IF oid IS NULL THEN RETURN NEW; END IF;
 IF NEW.status='paid' OR NEW.payload->>'status'='paid' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed');
 ELSIF NEW.status='cancelled' OR NEW.payload->>'status'='cancelled' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_payment_transition ON public.tenant_payment_transactions;
CREATE TRIGGER inventory_payment_transition AFTER INSERT OR UPDATE ON public.tenant_payment_transactions FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_payment_transition();
CREATE OR REPLACE FUNCTION public.selliboo_inventory_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF TG_TABLE_NAME='storefront_pending_orders' THEN oid=NEW.id;
 ELSIF TG_TABLE_NAME='tenant_order_records' THEN oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.order_key LIKE 'ref:%' THEN substring(NEW.order_key from 5) END);
 ELSE SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number LIMIT 1; END IF;
 IF oid IS NOT NULL AND (NEW.status='cancelled' OR NEW.payload->>'cancelled'='true') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_pending_cancel ON public.storefront_pending_orders;
CREATE TRIGGER inventory_pending_cancel AFTER UPDATE ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
DROP TRIGGER IF EXISTS inventory_pipeline_cancel ON public.tenant_order_records;
CREATE TRIGGER inventory_pipeline_cancel AFTER INSERT OR UPDATE ON public.tenant_order_records FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
CREATE OR REPLACE FUNCTION public.selliboo_guard_inventory_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE hold record; stock integer;
BEGIN
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now()) THEN RAISE EXCEPTION 'PRODUCT_HAS_ACTIVE_RESERVATIONS'; END IF;
  RETURN OLD;
 END IF;
 FOR hold IN SELECT variant_id,sum(quantity) qty FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now() GROUP BY variant_id LOOP
  IF hold.variant_id='' THEN stock=(NEW.payload->>'stockCount')::integer;
  ELSE SELECT (x->>'stockCount')::integer INTO stock FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE x->>'id'=hold.variant_id; END IF;
  IF stock IS NULL OR stock<hold.qty THEN RAISE EXCEPTION 'STOCK_BELOW_ACTIVE_RESERVATIONS'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_catalog_guard ON public.tenant_catalog_products;
CREATE TRIGGER inventory_catalog_guard BEFORE UPDATE OR DELETE ON public.tenant_catalog_products FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_inventory_edit();
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_history(),public.selliboo_expire_inventory_reservations(),public.selliboo_reserve_checkout_inventory(),public.selliboo_finish_inventory(uuid,text,text),public.selliboo_inventory_payment_transition(),public.selliboo_inventory_order_transition(),public.selliboo_guard_inventory_edit() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_expire_inventory_reservations(),public.selliboo_finish_inventory(uuid,text,text) TO service_role;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('selliboo-inventory-expiry','0 * * * *','SELECT public.selliboo_expire_inventory_reservations()');
NOTIFY pgrst,'reload schema';
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_tx_record_checkout_bundle(uuid,jsonb,jsonb,jsonb,text,text,date,bigint,text)'::regprocedure);
 definition=replace(definition,'COALESCE(NULLIF(p_payment_tx->>''id'', ''''), v_order_id)','COALESCE(NULLIF(p_payment_tx->>''key'', ''''), ''ref:'' || v_order_id)');
 definition=replace(definition,'BEGIN'||chr(10)||'  INSERT INTO public.storefront_pending_orders','BEGIN'||chr(10)||'  IF EXISTS(SELECT 1 FROM public.storefront_pending_orders WHERE id=v_order_id) THEN RAISE EXCEPTION ''CHECKOUT_ALREADY_COMMITTED''; END IF;'||chr(10)||'  INSERT INTO public.storefront_pending_orders');
 EXECUTE definition;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_abort_checkout(p_user_id uuid,p_order_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id AND status='confirmed') THEN RAISE EXCEPTION 'CANNOT_CANCEL_CONFIRMED_INVENTORY'; END IF;
 PERFORM public.selliboo_finish_inventory(p_user_id,p_order_id,'cancelled');
 UPDATE public.tenant_payment_transactions SET status='failed',payload=payload||jsonb_build_object('status','failed','paystackStatus','failed'),updated_at=now() WHERE user_id=p_user_id AND tx_key='ref:'||p_order_id AND status<>'paid';
 UPDATE public.storefront_pending_orders SET status='cancelled',payload=payload||jsonb_build_object('status','cancelled'),updated_at=now() WHERE user_id=p_user_id AND id=p_order_id AND status<>'paid';
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_merchant_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF NEW.status NOT IN ('paid','cancelled') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.status=OLD.status THEN RETURN NEW; END IF;
 SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number ORDER BY created_at DESC LIMIT 1;
 IF oid IS NOT NULL THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,CASE WHEN NEW.status='paid' THEN 'confirmed' ELSE 'cancelled' END); END IF;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_merchant_order_transition() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS inventory_merchant_order_transition ON public.orders;
CREATE TRIGGER inventory_merchant_order_transition AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_merchant_order_transition();
NOTIFY pgrst,'reload schema';
CREATE OR REPLACE FUNCTION public.selliboo_inventory_payment_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.tx_key LIKE 'ref:%' THEN substring(NEW.tx_key from 5) END);
 IF oid IS NULL THEN RETURN NEW; END IF;
 IF NEW.status IN ('paid','confirmed','overpaid') OR NEW.payload->>'status' IN ('paid','confirmed','overpaid') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed');
 ELSIF NEW.status IN ('cancelled','failed') OR NEW.payload->>'status' IN ('cancelled','failed') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF TG_TABLE_NAME='storefront_pending_orders' THEN oid=NEW.id;
 ELSE oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.order_key LIKE 'ref:%' THEN substring(NEW.order_key from 5) END); END IF;
 IF oid IS NOT NULL THEN
  IF NEW.status='cancelled' OR NEW.payload->>'cancelled'='true' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled');
  ELSIF NEW.status='paid' OR NEW.payload->>'autoStage'='paid' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed'); END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_tx_delete_tenant_data(uuid)'::regprocedure);
 definition=replace(definition,'BEGIN'||chr(10),'BEGIN'||chr(10)||'  DELETE FROM public.inventory_movements WHERE user_id=p_user_id;'||chr(10)||'  DELETE FROM public.inventory_reservations WHERE user_id=p_user_id;'||chr(10));
 EXECUTE definition;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_payment_transition(),public.selliboo_inventory_order_transition() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
CREATE OR REPLACE FUNCTION public.selliboo_guard_inventory_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE hold record; stock integer;
BEGIN
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now()) THEN RAISE EXCEPTION 'PRODUCT_HAS_ACTIVE_RESERVATIONS'; END IF;
  RETURN OLD;
 END IF;
 IF NEW.payload->'stockCount' IS DISTINCT FROM OLD.payload->'stockCount' OR NEW.payload->'variants' IS DISTINCT FROM OLD.payload->'variants' THEN
  IF (NEW.payload->>'inventoryVersion')::bigint IS DISTINCT FROM OLD.version THEN RAISE EXCEPTION 'STALE_INVENTORY_VERSION: refresh the catalog before changing stock'; END IF;
 END IF;
 IF COALESCE((NEW.payload->>'stockCount')::integer,0)<0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE (x->>'stockCount')::integer<0) THEN RAISE EXCEPTION 'NEGATIVE_STOCK'; END IF;
 FOR hold IN SELECT variant_id,sum(quantity) qty FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now() GROUP BY variant_id LOOP
  IF hold.variant_id='' THEN stock=(NEW.payload->>'stockCount')::integer;
  ELSE SELECT (x->>'stockCount')::integer INTO stock FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE x->>'id'=hold.variant_id; END IF;
  IF stock IS NULL OR stock<hold.qty THEN RAISE EXCEPTION 'STOCK_BELOW_ACTIVE_RESERVATIONS'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_finish_inventory(uuid,text,text)'::regprocedure);
 definition=replace(definition,'SELECT payload INTO prod FROM public.tenant_catalog_products','SELECT payload || jsonb_build_object(''inventoryVersion'',version) INTO prod FROM public.tenant_catalog_products');
 EXECUTE definition;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_guard_inventory_edit(),public.selliboo_finish_inventory(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_finish_inventory(uuid,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
DO $$ DECLARE definition text; BEGIN
 definition=replace(pg_get_functiondef('public.selliboo_tx_record_checkout_bundle(uuid,jsonb,jsonb,jsonb,text,text,date,bigint,text)'::regprocedure),chr(13),'');
 IF position('CHECKOUT_ALREADY_COMMITTED' in definition)=0 THEN
  definition=replace(definition,'BEGIN'||chr(10)||'  INSERT INTO public.storefront_pending_orders','BEGIN'||chr(10)||'  IF EXISTS(SELECT 1 FROM public.storefront_pending_orders WHERE id=v_order_id) THEN RAISE EXCEPTION ''CHECKOUT_ALREADY_COMMITTED''; END IF;'||chr(10)||'  INSERT INTO public.storefront_pending_orders');
 END IF;
 EXECUTE definition;
 definition=replace(pg_get_functiondef('public.selliboo_tx_delete_tenant_data(uuid)'::regprocedure),chr(13),'');
 IF position('inventory_movements' in definition)=0 THEN
  definition=replace(definition,'BEGIN'||chr(10),'BEGIN'||chr(10)||'  DELETE FROM public.inventory_movements WHERE user_id=p_user_id;'||chr(10)||'  DELETE FROM public.inventory_reservations WHERE user_id=p_user_id;'||chr(10));
 END IF;
 EXECUTE definition;
END $$;
NOTIFY pgrst,'reload schema';