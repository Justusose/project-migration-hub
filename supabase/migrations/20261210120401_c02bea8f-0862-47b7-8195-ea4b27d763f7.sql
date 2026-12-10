CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limit_counters_expires_idx ON public.rate_limit_counters (expires_at);
GRANT ALL ON public.rate_limit_counters TO service_role;
ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.rate_limit_blocks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  policy text NOT NULL,
  scope text NOT NULL,
  subject text NOT NULL,
  path text,
  ip_address text,
  hits integer NOT NULL,
  limit_value integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_limit_blocks_created_idx ON public.rate_limit_blocks (created_at DESC);
CREATE INDEX IF NOT EXISTS rate_limit_blocks_subject_idx ON public.rate_limit_blocks (subject, created_at DESC);
GRANT ALL ON public.rate_limit_blocks TO service_role;
ALTER TABLE public.rate_limit_blocks ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.selliboo_rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer, p_cost integer DEFAULT 1)
RETURNS TABLE(allowed boolean, hits integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_start timestamptz;
  v_hits integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 0 OR p_cost < 0 THEN
    RAISE EXCEPTION 'invalid_rate_limit_arguments';
  END IF;
  v_start := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.rate_limit_counters AS c (bucket_key, window_start, hits, expires_at)
  VALUES (p_key, v_start, p_cost, v_start + make_interval(secs => p_window_seconds))
  ON CONFLICT (bucket_key, window_start) DO UPDATE SET hits = c.hits + EXCLUDED.hits
  RETURNING c.hits INTO v_hits;
  RETURN QUERY SELECT v_hits <= p_limit, v_hits, v_start + make_interval(secs => p_window_seconds);
END $$;
REVOKE ALL ON FUNCTION public.selliboo_rate_limit_hit(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_rate_limit_hit(text, integer, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.selliboo_rate_limit_cleanup()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.rate_limit_counters WHERE expires_at < now() - interval '5 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.rate_limit_blocks WHERE created_at < now() - interval '30 days';
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.selliboo_rate_limit_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_rate_limit_cleanup() TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'selliboo-rate-limit-cleanup';
    PERFORM cron.schedule('selliboo-rate-limit-cleanup', '17 * * * *', 'SELECT public.selliboo_rate_limit_cleanup()');
  END IF;
END $$;

INSERT INTO private.schema_versions (version, name) VALUES (3, 'distributed_rate_limits') ON CONFLICT DO NOTHING;