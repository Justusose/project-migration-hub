CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE IF NOT EXISTS private.schema_versions (
  version integer PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON private.schema_versions FROM public, anon, authenticated;
GRANT SELECT ON private.schema_versions TO service_role;

CREATE OR REPLACE FUNCTION public.selliboo_schema_catalog()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object(
    'version', (SELECT max(version) FROM private.schema_versions),
    'tables', (SELECT coalesce(jsonb_agg(c.relname || ':' || CASE WHEN c.relrowsecurity THEN 'rls' ELSE 'norls' END ORDER BY c.relname), '[]')
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')),
    'columns', (SELECT coalesce(jsonb_agg(table_name || '.' || column_name || ':' || data_type ORDER BY table_name, column_name), '[]')
                FROM information_schema.columns WHERE table_schema = 'public'),
    'functions', (SELECT coalesce(jsonb_agg(DISTINCT n.nspname || '.' || p.proname), '[]')
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')),
    'policies', (SELECT coalesce(jsonb_agg(tablename || '.' || policyname ORDER BY tablename, policyname), '[]')
                 FROM pg_policies WHERE schemaname = 'public')
  );
$$;
REVOKE ALL ON FUNCTION public.selliboo_schema_catalog() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_schema_catalog() TO service_role;

INSERT INTO private.schema_versions(version, name) VALUES (1, 'reproducible baseline + drift detection') ON CONFLICT (version) DO NOTHING;