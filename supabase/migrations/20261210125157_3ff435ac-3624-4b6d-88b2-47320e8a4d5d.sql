CREATE TABLE public.ops_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area text NOT NULL,
  check_key text NOT NULL,
  severity text NOT NULL DEFAULT 'warning',
  title text NOT NULL,
  detail text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  last_notified_at timestamptz,
  notify_count integer NOT NULL DEFAULT 0,
  notify_last_result text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ops_alerts_severity_chk CHECK (severity IN ('warning','critical')),
  CONSTRAINT ops_alerts_status_chk CHECK (status IN ('open','acknowledged','resolved'))
);
CREATE UNIQUE INDEX ops_alerts_one_active_per_check ON public.ops_alerts (check_key) WHERE status <> 'resolved';
CREATE INDEX ops_alerts_recent ON public.ops_alerts (last_seen_at DESC);
GRANT ALL ON public.ops_alerts TO service_role;
ALTER TABLE public.ops_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role manages ops alerts" ON public.ops_alerts FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE TRIGGER update_ops_alerts_updated_at BEFORE UPDATE ON public.ops_alerts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.provider_call_stats (
  provider text NOT NULL,
  hour_start timestamptz NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  total_latency_ms bigint NOT NULL DEFAULT 0,
  max_latency_ms integer NOT NULL DEFAULT 0,
  last_error_status integer,
  last_error_at timestamptz,
  PRIMARY KEY (provider, hour_start)
);
GRANT ALL ON public.provider_call_stats TO service_role;
ALTER TABLE public.provider_call_stats ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role manages provider stats" ON public.provider_call_stats FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.selliboo_record_provider_call(p_provider text, p_ok boolean, p_status integer, p_latency_ms integer)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.provider_call_stats AS s (provider, hour_start, calls, errors, total_latency_ms, max_latency_ms, last_error_status, last_error_at)
  VALUES (p_provider, date_trunc('hour', now()), 1, CASE WHEN p_ok THEN 0 ELSE 1 END, greatest(p_latency_ms,0), greatest(p_latency_ms,0),
          CASE WHEN p_ok THEN NULL ELSE p_status END, CASE WHEN p_ok THEN NULL ELSE now() END)
  ON CONFLICT (provider, hour_start) DO UPDATE SET
    calls = s.calls + 1,
    errors = s.errors + CASE WHEN p_ok THEN 0 ELSE 1 END,
    total_latency_ms = s.total_latency_ms + greatest(p_latency_ms,0),
    max_latency_ms = greatest(s.max_latency_ms, p_latency_ms),
    last_error_status = CASE WHEN p_ok THEN s.last_error_status ELSE p_status END,
    last_error_at = CASE WHEN p_ok THEN s.last_error_at ELSE now() END;
$$;
REVOKE ALL ON FUNCTION public.selliboo_record_provider_call(text, boolean, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_record_provider_call(text, boolean, integer, integer) TO service_role;

DELETE FROM public.provider_call_stats WHERE hour_start < now() - interval '30 days';
INSERT INTO private.schema_versions (version, name) VALUES (5, 'ops_monitoring') ON CONFLICT DO NOTHING;