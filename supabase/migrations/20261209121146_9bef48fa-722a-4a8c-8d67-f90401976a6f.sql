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