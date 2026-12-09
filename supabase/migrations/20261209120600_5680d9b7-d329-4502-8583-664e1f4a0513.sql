DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_tx_record_checkout_bundle(uuid,jsonb,jsonb,jsonb,text,text,date,bigint,text)'::regprocedure);
 definition=replace(definition,'COALESCE(NULLIF(p_payment_tx->>''id'', ''''), v_order_id)','COALESCE(NULLIF(p_payment_tx->>''key'', ''''), ''ref:'' || v_order_id)');
 definition=replace(definition,'BEGIN'||chr(10)||'  INSERT INTO public.storefront_pending_orders','BEGIN'||chr(10)||'  IF EXISTS(SELECT 1 FROM public.storefront_pending_orders WHERE id=v_order_id) THEN RAISE EXCEPTION ''CHECKOUT_ALREADY_COMMITTED''; END IF;'||chr(10)||'  INSERT INTO public.storefront_pending_orders');
 EXECUTE definition;
END $$;
CREATE FUNCTION public.selliboo_abort_checkout(p_user_id uuid,p_order_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id AND status='confirmed') THEN RAISE EXCEPTION 'CANNOT_CANCEL_CONFIRMED_INVENTORY'; END IF;
 PERFORM public.selliboo_finish_inventory(p_user_id,p_order_id,'cancelled');
 UPDATE public.tenant_payment_transactions SET status='failed',payload=payload||jsonb_build_object('status','failed','paystackStatus','failed'),updated_at=now() WHERE user_id=p_user_id AND tx_key='ref:'||p_order_id AND status<>'paid';
 UPDATE public.storefront_pending_orders SET status='cancelled',payload=payload||jsonb_build_object('status','cancelled'),updated_at=now() WHERE user_id=p_user_id AND id=p_order_id AND status<>'paid';
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) TO service_role;
CREATE FUNCTION public.selliboo_inventory_merchant_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF NEW.status NOT IN ('paid','cancelled') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.status=OLD.status THEN RETURN NEW; END IF;
 SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number ORDER BY created_at DESC LIMIT 1;
 IF oid IS NOT NULL THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,CASE WHEN NEW.status='paid' THEN 'confirmed' ELSE 'cancelled' END); END IF;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_merchant_order_transition() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER inventory_merchant_order_transition AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_merchant_order_transition();
NOTIFY pgrst,'reload schema';