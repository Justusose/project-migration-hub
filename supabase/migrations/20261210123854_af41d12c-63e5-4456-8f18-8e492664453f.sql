CREATE TABLE public.merchant_rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  policy text NOT NULL DEFAULT 'all',
  period text NOT NULL,
  max_requests integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  note text NOT NULL DEFAULT '',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT merchant_rate_limits_period_chk CHECK (period IN ('daily','weekly','monthly')),
  CONSTRAINT merchant_rate_limits_policy_chk CHECK (policy IN ('all','ai','payments','checkout','documents','merchant_api','storefront_public','oauth','auth')),
  CONSTRAINT merchant_rate_limits_max_chk CHECK (max_requests BETWEEN 1 AND 100000000),
  CONSTRAINT merchant_rate_limits_unique UNIQUE (user_id, policy, period)
);
GRANT ALL ON public.merchant_rate_limits TO service_role;
ALTER TABLE public.merchant_rate_limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role manages merchant rate limits" ON public.merchant_rate_limits FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE TRIGGER update_merchant_rate_limits_updated_at BEFORE UPDATE ON public.merchant_rate_limits FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
INSERT INTO private.schema_versions (version, name) VALUES (4, 'merchant_rate_limits') ON CONFLICT DO NOTHING;