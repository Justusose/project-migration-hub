CREATE TABLE IF NOT EXISTS public.document_link_revocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  document_key text NOT NULL CHECK (length(document_key) BETWEEN 1 AND 300),
  document_type text NOT NULL DEFAULT 'all' CHECK (document_type IN ('all','invoice','receipt')),
  link_id text CHECK (link_id IS NULL OR length(link_id) BETWEEN 8 AND 64),
  revoked_before timestamptz,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  revoked_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (link_id IS NOT NULL OR revoked_before IS NOT NULL)
);
GRANT SELECT ON public.document_link_revocations TO authenticated;
GRANT ALL ON public.document_link_revocations TO service_role;
ALTER TABLE public.document_link_revocations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Merchants read own document revocations" ON public.document_link_revocations
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE INDEX IF NOT EXISTS document_link_revocations_lookup
  ON public.document_link_revocations (user_id, document_key, created_at DESC);
INSERT INTO private.schema_versions (version, name)
  VALUES (2, 'document_link_revocations') ON CONFLICT (version) DO NOTHING;