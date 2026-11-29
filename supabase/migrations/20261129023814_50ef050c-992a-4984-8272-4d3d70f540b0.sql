CREATE TABLE public.social_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('whatsapp','instagram','facebook','tiktok')),
  account_id text NOT NULL DEFAULT '',
  account_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'connected',
  access_token text,
  refresh_token text,
  token_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform)
);
CREATE INDEX social_connections_platform_account_idx ON public.social_connections (platform, account_id);
GRANT SELECT (id, user_id, platform, account_id, account_name, status, token_expires_at, created_at, updated_at) ON public.social_connections TO authenticated;
GRANT ALL ON public.social_connections TO service_role;
ALTER TABLE public.social_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owners can view their connections" ON public.social_connections
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE TRIGGER update_social_connections_updated_at BEFORE UPDATE ON public.social_connections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();