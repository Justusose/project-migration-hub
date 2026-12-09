CREATE UNIQUE INDEX IF NOT EXISTS tenant_payment_transactions_provider_reference_unique
  ON public.tenant_payment_transactions (provider, lower(reference))
  WHERE reference IS NOT NULL AND btrim(reference) <> '';

CREATE OR REPLACE FUNCTION public.selliboo_guard_payment_order_relationship()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_old_order_id text;
  v_new_order_id text;
  v_old_order_number text;
  v_new_order_number text;
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'A payment transaction cannot be reassigned to another merchant';
  END IF;

  IF NEW.tx_key IS DISTINCT FROM OLD.tx_key THEN
    RAISE EXCEPTION 'A payment transaction cannot be reassigned to another payment intent';
  END IF;

  v_old_order_id := NULLIF(btrim(COALESCE(OLD.payload->>'orderId', '')), '');
  v_new_order_id := NULLIF(btrim(COALESCE(NEW.payload->>'orderId', '')), '');
  IF v_old_order_id IS NOT NULL AND v_new_order_id IS DISTINCT FROM v_old_order_id THEN
    RAISE EXCEPTION 'A payment transaction cannot be reassigned to another order ID';
  END IF;

  v_old_order_number := NULLIF(btrim(COALESCE(OLD.payload->>'orderNumber', '')), '');
  v_new_order_number := NULLIF(btrim(COALESCE(NEW.payload->>'orderNumber', '')), '');
  IF v_old_order_number IS NOT NULL AND v_new_order_number IS DISTINCT FROM v_old_order_number THEN
    RAISE EXCEPTION 'A payment transaction cannot be reassigned to another order number';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenant_payment_order_relationship ON public.tenant_payment_transactions;
CREATE TRIGGER trg_tenant_payment_order_relationship
  BEFORE UPDATE ON public.tenant_payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_payment_order_relationship();