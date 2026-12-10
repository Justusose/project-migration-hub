-- Selliboo Incremental PostgreSQL Upgrade: Server-Side MFA (AAL2) Assurance & Recovery
-- Use this script if you ALREADY applied earlier schema versions.
-- Enforces selliboo_is_aal2() across sensitive tables, creates merchant_mfa_recovery_codes,
-- and expands merchant_security_notifications.
-- Fully idempotent: safe to run repeatedly in Supabase SQL Editor.

-- ============================================================================
-- Selliboo Enterprise Shared Functions & Optimistic Concurrency Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.selliboo_bump_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.version IS NULL OR NEW.version = OLD.version THEN
    NEW.version := OLD.version + 1;
  ELSIF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: stale version % < current % on %',
      NEW.version, OLD.version, TG_TABLE_NAME
      USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.selliboo_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (SELECT auth.uid()) AND role = 'admin'
  );
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.selliboo_is_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.selliboo_auth_aal()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(NULLIF((SELECT auth.jwt() ->> 'aal'), ''), 'aal1');
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_auth_aal() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.selliboo_auth_aal() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.selliboo_is_aal2()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (SELECT public.selliboo_auth_aal()) = 'aal2';
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_is_aal2() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.selliboo_is_aal2() TO authenticated, service_role;


DO $$
BEGIN
  ALTER TABLE public.merchant_security_notifications
    DROP CONSTRAINT IF EXISTS merchant_security_notifications_kind_check;
  ALTER TABLE public.merchant_security_notifications
    ADD CONSTRAINT merchant_security_notifications_kind_check CHECK (
      kind IN (
        'payout_account_changed',
        'mfa_enabled',
        'mfa_disabled',
        'mfa_recovery_used',
        'recovery_codes_regenerated',
        'sessions_revoked',
        'password_changed',
        'mfa_step_up_blocked',
        'refund_issued',
        'role_changed',
        'impersonation_started'
      )
    );
EXCEPTION WHEN undefined_table THEN
  NULL;
END
$$;
GRANT UPDATE (read_at) ON public.merchant_security_notifications TO authenticated;
DROP POLICY IF EXISTS merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications;
CREATE POLICY merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE TABLE IF NOT EXISTS public.merchant_mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL,
  code_hash text NOT NULL,
  used_at timestamptz,
  used_ip text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.merchant_mfa_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.merchant_mfa_recovery_codes TO service_role;
ALTER TABLE public.merchant_mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_mfa_recovery_codes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_mfa_recovery_codes_owner_aal2 ON public.merchant_mfa_recovery_codes;
CREATE POLICY merchant_mfa_recovery_codes_owner_aal2 ON public.merchant_mfa_recovery_codes
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id AND (SELECT public.selliboo_is_aal2()));
DROP TRIGGER IF EXISTS trg_merchant_mfa_recovery_codes_version ON public.merchant_mfa_recovery_codes;
CREATE TRIGGER trg_merchant_mfa_recovery_codes_version
  BEFORE UPDATE ON public.merchant_mfa_recovery_codes
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();
CREATE INDEX IF NOT EXISTS merchant_mfa_recovery_codes_user_idx
  ON public.merchant_mfa_recovery_codes (user_id, created_at DESC);

DROP POLICY IF EXISTS tenant_inbox_staff_owner ON public.tenant_inbox_staff;
DROP POLICY IF EXISTS tenant_inbox_staff_owner_read ON public.tenant_inbox_staff;
DROP POLICY IF EXISTS tenant_inbox_staff_owner_write_aal2 ON public.tenant_inbox_staff;
CREATE POLICY tenant_inbox_staff_owner_read ON public.tenant_inbox_staff
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE POLICY tenant_inbox_staff_owner_write_aal2 ON public.tenant_inbox_staff
  FOR ALL TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND (SELECT public.selliboo_is_aal2())
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND (SELECT public.selliboo_is_aal2())
  );

DROP POLICY IF EXISTS meta_ad_campaigns_owner ON public.meta_ad_campaigns;
DROP POLICY IF EXISTS meta_ad_campaigns_owner_read ON public.meta_ad_campaigns;
DROP POLICY IF EXISTS meta_ad_campaigns_owner_write ON public.meta_ad_campaigns;
CREATE POLICY meta_ad_campaigns_owner_read ON public.meta_ad_campaigns
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE POLICY meta_ad_campaigns_owner_write ON public.meta_ad_campaigns
  FOR ALL TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND ((status <> 'ACTIVE' AND daily_budget_minor < 2500000) OR (SELECT public.selliboo_is_aal2()))
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND ((status <> 'ACTIVE' AND daily_budget_minor < 2500000) OR (SELECT public.selliboo_is_aal2()))
  );

DROP POLICY IF EXISTS meta_ad_sets_owner ON public.meta_ad_sets;
DROP POLICY IF EXISTS meta_ad_sets_owner_read ON public.meta_ad_sets;
DROP POLICY IF EXISTS meta_ad_sets_owner_write ON public.meta_ad_sets;
CREATE POLICY meta_ad_sets_owner_read ON public.meta_ad_sets
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE POLICY meta_ad_sets_owner_write ON public.meta_ad_sets
  FOR ALL TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND ((status <> 'ACTIVE' AND daily_budget_minor < 2500000) OR (SELECT public.selliboo_is_aal2()))
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND ((status <> 'ACTIVE' AND daily_budget_minor < 2500000) OR (SELECT public.selliboo_is_aal2()))
  );

DROP POLICY IF EXISTS meta_ads_owner ON public.meta_ads;
DROP POLICY IF EXISTS meta_ads_owner_read ON public.meta_ads;
DROP POLICY IF EXISTS meta_ads_owner_write ON public.meta_ads;
CREATE POLICY meta_ads_owner_read ON public.meta_ads
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE POLICY meta_ads_owner_write ON public.meta_ads
  FOR ALL TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND (status <> 'ACTIVE' OR (SELECT public.selliboo_is_aal2()))
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
    AND (status <> 'ACTIVE' OR (SELECT public.selliboo_is_aal2()))
  );

DROP POLICY IF EXISTS platform_settings_admin ON public.platform_settings;
DROP POLICY IF EXISTS platform_settings_admin_read ON public.platform_settings;
DROP POLICY IF EXISTS platform_settings_admin_write_aal2 ON public.platform_settings;
CREATE POLICY platform_settings_admin_read ON public.platform_settings
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()));
CREATE POLICY platform_settings_admin_write_aal2 ON public.platform_settings
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()))
  WITH CHECK ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()));

DROP POLICY IF EXISTS platform_fee_overrides_admin ON public.platform_fee_overrides;
DROP POLICY IF EXISTS platform_fee_overrides_admin_read ON public.platform_fee_overrides;
DROP POLICY IF EXISTS platform_fee_overrides_admin_write_aal2 ON public.platform_fee_overrides;
CREATE POLICY platform_fee_overrides_admin_read ON public.platform_fee_overrides
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()));
CREATE POLICY platform_fee_overrides_admin_write_aal2 ON public.platform_fee_overrides
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()))
  WITH CHECK ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()));

-- ============================================================================
-- MFA Assurance Level (AAL2) Enforcement on Role Management & Core Security
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'user_roles'
  ) THEN
    ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.user_roles FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS user_roles_self_or_admin_read ON public.user_roles;
    DROP POLICY IF EXISTS user_roles_admin_write_aal2 ON public.user_roles;
    CREATE POLICY user_roles_self_or_admin_read ON public.user_roles
      FOR SELECT TO authenticated
      USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
    CREATE POLICY user_roles_admin_write_aal2 ON public.user_roles
      FOR ALL TO authenticated
      USING ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()))
      WITH CHECK ((SELECT public.selliboo_is_admin()) AND (SELECT public.selliboo_is_aal2()));
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
