-- 1) Add nullable customer_id to public.orders (safe to re-run)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_id uuid
  REFERENCES public.customers(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS orders_user_customer_idx
  ON public.orders (user_id, customer_id);

-- Ensure an order can only link to a customer owned by the same merchant
CREATE OR REPLACE FUNCTION public.validate_order_customer_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.customers c
      WHERE c.id = NEW.customer_id
        AND c.user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'Order customer does not belong to this merchant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.validate_order_customer_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS orders_validate_customer_owner ON public.orders;
CREATE TRIGGER orders_validate_customer_owner
  BEFORE INSERT OR UPDATE OF customer_id, user_id ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_order_customer_owner();

-- 2) Safe backfill: link existing orders ONLY when the merchant has
--    exactly one customer with that normalized name (never guesses duplicates)
WITH unique_customers AS (
  SELECT
    user_id,
    lower(btrim(name)) AS norm_name,
    (array_agg(id))[1] AS customer_id
  FROM public.customers
  WHERE btrim(name) <> ''
  GROUP BY user_id, lower(btrim(name))
  HAVING count(*) = 1
)
UPDATE public.orders o
SET customer_id = uc.customer_id
FROM unique_customers uc
WHERE o.customer_id IS NULL
  AND o.user_id = uc.user_id
  AND lower(btrim(o.customer_name)) = uc.norm_name;

-- 3) Re-assert unique constraint idempotently (already defined in initial schema)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'orders'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) ILIKE '%(user_id, order_number)%'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_user_order_number_key UNIQUE (user_id, order_number);
  END IF;
END;
$$;

-- 4) Atomic per-merchant order number counter (starts after existing max, min 1001)
CREATE TABLE IF NOT EXISTS public.merchant_order_counters (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  last_number integer NOT NULL DEFAULT 1000,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.merchant_order_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_order_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.merchant_order_counters TO service_role;

CREATE OR REPLACE FUNCTION public.selliboo_next_order_number(p_user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_seed integer;
  v_next integer;
BEGIN
  v_user_id := COALESCE(p_user_id, auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- Prevent authenticated users from advancing another merchant's counter
  IF current_setting('role', true) <> 'service_role' AND v_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  SELECT GREATEST(
    COALESCE((SELECT max(order_number) FROM public.orders WHERE user_id = v_user_id), 1000),
    COALESCE((SELECT max(order_number) FROM public.storefront_pending_orders WHERE user_id = v_user_id), 1000),
    1000
  )
  INTO v_seed;

  INSERT INTO public.merchant_order_counters (user_id, last_number, updated_at)
  VALUES (v_user_id, v_seed + 1, now())
  ON CONFLICT (user_id) DO UPDATE
  SET
    last_number = GREATEST(public.merchant_order_counters.last_number, v_seed) + 1,
    updated_at = now()
  RETURNING last_number INTO v_next;

  RETURN v_next;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.selliboo_next_order_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.selliboo_next_order_number(uuid) TO authenticated, service_role;

-- 5) Track schema version & reload PostgREST cache
INSERT INTO private.schema_versions (version, name)
VALUES (6, 'orders_customer_id_and_atomic_order_number')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
