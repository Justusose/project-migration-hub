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