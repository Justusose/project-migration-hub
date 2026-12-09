CREATE TABLE public.inventory_reservations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL,
 product_id text NOT NULL, variant_id text NOT NULL DEFAULT '', quantity integer NOT NULL CHECK(quantity > 0),
 status text NOT NULL DEFAULT 'held' CHECK(status IN ('held','confirmed','cancelled','expired')),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,order_id,product_id,variant_id)
);
GRANT SELECT ON public.inventory_reservations TO authenticated;
GRANT ALL ON public.inventory_reservations TO service_role;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventory_reservations_owner ON public.inventory_reservations FOR SELECT TO authenticated USING(user_id = auth.uid());
CREATE INDEX inventory_reservations_active ON public.inventory_reservations(user_id,product_id,variant_id,expires_at) WHERE status='held';
CREATE INDEX inventory_reservations_order ON public.inventory_reservations(user_id,order_id);
CREATE TABLE public.inventory_movements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reservation_id uuid REFERENCES public.inventory_reservations(id),
 user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL, product_id text NOT NULL, variant_id text NOT NULL DEFAULT '',
 quantity integer NOT NULL CHECK(quantity > 0), kind text NOT NULL CHECK(kind IN ('reserved','confirmed','cancelled','expired')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(reservation_id,kind)
);
GRANT SELECT ON public.inventory_movements TO authenticated;
GRANT SELECT,INSERT ON public.inventory_movements TO service_role;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventory_movements_owner ON public.inventory_movements FOR SELECT TO authenticated USING(user_id=auth.uid());
CREATE INDEX inventory_movements_merchant ON public.inventory_movements(user_id,created_at);
CREATE FUNCTION public.selliboo_inventory_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
CREATE TRIGGER inventory_reservation_history BEFORE INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
-- History insertion needs the reservation to exist first.
DROP TRIGGER inventory_reservation_history ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_history AFTER INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
CREATE TRIGGER inventory_reservation_updated BEFORE UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE FUNCTION public.selliboo_expire_inventory_reservations() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE n integer;
BEGIN
 UPDATE public.inventory_reservations SET status='expired' WHERE status='held' AND expires_at<=now();
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
CREATE FUNCTION public.selliboo_reserve_checkout_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
CREATE TRIGGER storefront_checkout_reserve AFTER INSERT ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_reserve_checkout_inventory();
CREATE FUNCTION public.selliboo_finish_inventory(p_user_id uuid,p_order_id text,p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
CREATE FUNCTION public.selliboo_inventory_payment_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.tx_key LIKE 'ref:%' THEN substring(NEW.tx_key from 5) END);
 IF oid IS NULL THEN RETURN NEW; END IF;
 IF NEW.status='paid' OR NEW.payload->>'status'='paid' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed');
 ELSIF NEW.status='cancelled' OR NEW.payload->>'status'='cancelled' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_payment_transition AFTER INSERT OR UPDATE ON public.tenant_payment_transactions FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_payment_transition();
CREATE FUNCTION public.selliboo_inventory_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF TG_TABLE_NAME='storefront_pending_orders' THEN oid=NEW.id;
 ELSIF TG_TABLE_NAME='tenant_order_records' THEN oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.order_key LIKE 'ref:%' THEN substring(NEW.order_key from 5) END);
 ELSE SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number LIMIT 1; END IF;
 IF oid IS NOT NULL AND (NEW.status='cancelled' OR NEW.payload->>'cancelled'='true') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_pending_cancel AFTER UPDATE ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
CREATE TRIGGER inventory_pipeline_cancel AFTER INSERT OR UPDATE ON public.tenant_order_records FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
CREATE FUNCTION public.selliboo_guard_inventory_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
CREATE TRIGGER inventory_catalog_guard BEFORE UPDATE OR DELETE ON public.tenant_catalog_products FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_inventory_edit();
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_history(),public.selliboo_expire_inventory_reservations(),public.selliboo_reserve_checkout_inventory(),public.selliboo_finish_inventory(uuid,text,text),public.selliboo_inventory_payment_transition(),public.selliboo_inventory_order_transition(),public.selliboo_guard_inventory_edit() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_expire_inventory_reservations(),public.selliboo_finish_inventory(uuid,text,text) TO service_role;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('selliboo-inventory-expiry','0 * * * *','SELECT public.selliboo_expire_inventory_reservations()');
NOTIFY pgrst,'reload schema';