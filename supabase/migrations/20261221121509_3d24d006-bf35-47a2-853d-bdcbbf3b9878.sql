CREATE TABLE IF NOT EXISTS public.merchant_mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL,
  code_hash text NOT NULL,
  used_at timestamp with time zone,
  used_ip text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
GRANT SELECT ON public.merchant_mfa_recovery_codes TO authenticated;
GRANT ALL ON public.merchant_mfa_recovery_codes TO service_role;
ALTER TABLE public.merchant_mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_mfa_recovery_codes_owner_aal2 ON public.merchant_mfa_recovery_codes;
CREATE POLICY merchant_mfa_recovery_codes_owner_aal2 ON public.merchant_mfa_recovery_codes
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id AND (SELECT public.selliboo_is_aal2()));

CREATE INDEX IF NOT EXISTS merchant_mfa_recovery_codes_user_idx
  ON public.merchant_mfa_recovery_codes (user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_merchant_mfa_recovery_codes_version ON public.merchant_mfa_recovery_codes;
CREATE TRIGGER trg_merchant_mfa_recovery_codes_version
  BEFORE UPDATE ON public.merchant_mfa_recovery_codes
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

DROP POLICY IF EXISTS merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications;
CREATE POLICY merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS user_roles_admin_write_aal2 ON public.user_roles;
CREATE POLICY user_roles_admin_write_aal2 ON public.user_roles
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()))
  WITH CHECK ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()));

DROP POLICY IF EXISTS user_roles_self_or_admin_read ON public.user_roles;
CREATE POLICY user_roles_self_or_admin_read ON public.user_roles
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));

INSERT INTO private.schema_versions (version, name)
VALUES (7, 'record_mfa_recovery_codes_and_access_policies')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
