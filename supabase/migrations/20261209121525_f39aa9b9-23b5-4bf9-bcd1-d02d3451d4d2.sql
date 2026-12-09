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