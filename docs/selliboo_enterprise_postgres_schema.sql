-- Selliboo Complete Enterprise Normalized PostgreSQL Schema
-- Covers 83 normalized tables across Storefronts/CRM (34), Meta Platform (28),
-- Enterprise Control Plane (13), and Webhook Reliability (7), plus atomic RPCs,
-- optimistic concurrency triggers, foreign keys, unique constraints, and RLS.
-- Fully idempotent: safe to run on a fresh database or re-run over an earlier version.
-- Run in Supabase SQL Editor or ask Lovable to apply as a migration.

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

-- ============================================================================
-- 1. Storefronts, Merchant Settings, Channels, Orders, Payments & CRM (28 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tenant_storefronts (
  slug text PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  business_name text NOT NULL DEFAULT '',
  tagline text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  whatsapp_phone text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'NGN',
  custom_domain text,
  published boolean NOT NULL DEFAULT false,
  logo_url text,
  banner_url text,
  delivery_fee integer NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
  free_delivery_over integer,
  paystack_enabled boolean NOT NULL DEFAULT false,
  bank_transfer_enabled boolean NOT NULL DEFAULT false,
  theme jsonb NOT NULL DEFAULT '{}'::jsonb,
  trust jsonb NOT NULL DEFAULT '{}'::jsonb,
  pixels jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_storefronts ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS tenant_storefronts_custom_domain_uidx
  ON public.tenant_storefronts (lower(trim(custom_domain)))
  WHERE custom_domain IS NOT NULL AND trim(custom_domain) <> '';
CREATE INDEX IF NOT EXISTS tenant_storefronts_phone_idx
  ON public.tenant_storefronts (right(regexp_replace(whatsapp_phone, '\D', '', 'g'), 10));
CREATE INDEX IF NOT EXISTS tenant_storefronts_published_idx
  ON public.tenant_storefronts (published, updated_at DESC);
ALTER TABLE public.tenant_storefronts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_storefronts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_storefronts_owner_all ON public.tenant_storefronts;
CREATE POLICY tenant_storefronts_owner_all ON public.tenant_storefronts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_storefronts_version ON public.tenant_storefronts;
CREATE TRIGGER trg_tenant_storefronts_version
  BEFORE UPDATE ON public.tenant_storefronts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_coupons (
  id text PRIMARY KEY,
  storefront_slug text NOT NULL REFERENCES public.tenant_storefronts(slug) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  code text NOT NULL,
  discount_type text NOT NULL DEFAULT 'percent' CHECK (discount_type IN ('percent', 'fixed')),
  discount_value integer NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_order_amount integer NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),
  max_uses integer,
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS storefront_coupons_slug_code_uidx
  ON public.storefront_coupons (storefront_slug, upper(trim(code)));
CREATE INDEX IF NOT EXISTS storefront_coupons_user_idx ON public.storefront_coupons (user_id);
ALTER TABLE public.storefront_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_coupons FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_coupons_owner ON public.storefront_coupons;
CREATE POLICY storefront_coupons_owner ON public.storefront_coupons
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_coupons_version ON public.storefront_coupons;
CREATE TRIGGER trg_storefront_coupons_version
  BEFORE UPDATE ON public.storefront_coupons
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_pending_orders (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storefront_slug text REFERENCES public.tenant_storefronts(slug) ON DELETE SET NULL,
  order_number integer NOT NULL,
  payment_reference text,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  customer_email text NOT NULL DEFAULT '',
  total integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  payment_method text NOT NULL DEFAULT 'transfer',
  payment_status text NOT NULL DEFAULT 'pending',
  status text NOT NULL DEFAULT 'awaiting',
  acked boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, order_number)
);
CREATE UNIQUE INDEX IF NOT EXISTS storefront_pending_orders_payref_uidx
  ON public.storefront_pending_orders (payment_reference)
  WHERE payment_reference IS NOT NULL AND trim(payment_reference) <> '';
CREATE INDEX IF NOT EXISTS storefront_pending_orders_user_ack_idx
  ON public.storefront_pending_orders (user_id, acked, created_at DESC);
ALTER TABLE public.storefront_pending_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_pending_orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_pending_orders_owner ON public.storefront_pending_orders;
CREATE POLICY storefront_pending_orders_owner ON public.storefront_pending_orders
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_pending_orders_version ON public.storefront_pending_orders;
CREATE TRIGGER trg_storefront_pending_orders_version
  BEFORE UPDATE ON public.storefront_pending_orders
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_pending_inquiries (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storefront_slug text REFERENCES public.tenant_storefronts(slug) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'Storefront',
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  acked boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS storefront_pending_inquiries_user_ack_idx
  ON public.storefront_pending_inquiries (user_id, acked, created_at DESC);
ALTER TABLE public.storefront_pending_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_pending_inquiries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_pending_inquiries_owner ON public.storefront_pending_inquiries;
CREATE POLICY storefront_pending_inquiries_owner ON public.storefront_pending_inquiries
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_pending_inquiries_version ON public.storefront_pending_inquiries;
CREATE TRIGGER trg_storefront_pending_inquiries_version
  BEFORE UPDATE ON public.storefront_pending_inquiries
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Server-only encrypted channel credentials & metadata (replaces JSON blob channels)
CREATE TABLE IF NOT EXISTS public.tenant_channel_configs (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('whatsapp', 'instagram', 'facebook', 'tiktok', 'tiktok_business')),
  meta_user_id text,
  connected boolean NOT NULL DEFAULT false,
  connection_mode text,
  auth_provider text,
  account_id text NOT NULL DEFAULT '',
  account_name text NOT NULL DEFAULT '',
  handle text NOT NULL DEFAULT '',
  linked_page_id text,
  linked_page_name text,
  waba_id text,
  business_id text,
  app_id text,
  config_id text,
  token_type text,
  token_ref text,
  coexistence_mode boolean NOT NULL DEFAULT false,
  encrypted_access_token text,
  encrypted_refresh_token text,
  encrypted_app_secret text,
  verify_token text,
  granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_expires_at timestamptz,
  last_token_refresh_at timestamptz,
  last_health_check jsonb,
  capabilities_snapshot jsonb,
  connection_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform)
);
CREATE UNIQUE INDEX IF NOT EXISTS tenant_channel_configs_active_account_uidx
  ON public.tenant_channel_configs (platform, account_id)
  WHERE connected = true AND account_id <> '';
CREATE INDEX IF NOT EXISTS tenant_channel_configs_meta_user_idx
  ON public.tenant_channel_configs (meta_user_id)
  WHERE meta_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenant_channel_configs_waba_idx
  ON public.tenant_channel_configs (waba_id)
  WHERE waba_id IS NOT NULL AND connected = true;
ALTER TABLE public.tenant_channel_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_channel_configs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_channel_configs_deny_client ON public.tenant_channel_configs;
CREATE POLICY tenant_channel_configs_deny_client ON public.tenant_channel_configs
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_tenant_channel_configs_version ON public.tenant_channel_configs;
CREATE TRIGGER trg_tenant_channel_configs_version
  BEFORE UPDATE ON public.tenant_channel_configs
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE OR REPLACE FUNCTION public.selliboo_guard_customer_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(OLD.provider_scoped_id, '') <> '' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.provider IS DISTINCT FROM OLD.provider
       OR NEW.asset_id IS DISTINCT FROM OLD.asset_id
       OR NEW.provider_scoped_id IS DISTINCT FROM OLD.provider_scoped_id THEN
      RAISE EXCEPTION 'IMMUTABLE_CUSTOMER_IDENTITY: cannot alter (user_id, provider, asset_id, provider_scoped_id) on %', OLD.id
        USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.tenant_external_contacts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'whatsapp'
    CHECK (provider IN ('whatsapp', 'instagram', 'facebook', 'tiktok')),
  asset_id text NOT NULL DEFAULT 'default',
  provider_scoped_id text NOT NULL DEFAULT '',
  contact_key text NOT NULL,
  external_id text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  handle text,
  phone text,
  conversation_id text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, contact_key)
);
ALTER TABLE public.tenant_external_contacts
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'whatsapp',
  ADD COLUMN IF NOT EXISTS asset_id text NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS provider_scoped_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS handle text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS conversation_id text,
  ADD COLUMN IF NOT EXISTS first_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.tenant_external_contacts
  DROP CONSTRAINT IF EXISTS tenant_external_contacts_provider_check;
ALTER TABLE public.tenant_external_contacts
  ADD CONSTRAINT tenant_external_contacts_provider_check
    CHECK (provider IN ('whatsapp', 'instagram', 'facebook', 'tiktok'));
CREATE UNIQUE INDEX IF NOT EXISTS tenant_external_contacts_scoped_uidx
  ON public.tenant_external_contacts (user_id, provider, asset_id, provider_scoped_id)
  WHERE provider_scoped_id <> '';
CREATE INDEX IF NOT EXISTS tenant_external_contacts_convo_idx
  ON public.tenant_external_contacts (user_id, conversation_id)
  WHERE conversation_id IS NOT NULL AND conversation_id <> '';
CREATE INDEX IF NOT EXISTS tenant_external_contacts_display_idx
  ON public.tenant_external_contacts (user_id, provider, asset_id, lower(trim(display_name)));
ALTER TABLE public.tenant_external_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_external_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_external_contacts_owner ON public.tenant_external_contacts;
CREATE POLICY tenant_external_contacts_owner ON public.tenant_external_contacts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_external_contacts_immutable ON public.tenant_external_contacts;
CREATE TRIGGER trg_tenant_external_contacts_immutable
  BEFORE UPDATE ON public.tenant_external_contacts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_customer_identity_immutable();
DROP TRIGGER IF EXISTS trg_tenant_external_contacts_version ON public.tenant_external_contacts;
CREATE TRIGGER trg_tenant_external_contacts_version
  BEFORE UPDATE ON public.tenant_external_contacts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_settings (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan_id text NOT NULL DEFAULT 'free',
  credits_balance integer NOT NULL DEFAULT 250,
  business_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  notifications jsonb NOT NULL DEFAULT '{}'::jsonb,
  billing jsonb NOT NULL DEFAULT '{}'::jsonb,
  payout jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_settings_owner ON public.tenant_settings;
CREATE POLICY tenant_settings_owner ON public.tenant_settings
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_settings_version ON public.tenant_settings;
CREATE TRIGGER trg_tenant_settings_version
  BEFORE UPDATE ON public.tenant_settings
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.merchant_payout_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'paystack' CHECK (provider = 'paystack'),
  subaccount_code text NOT NULL CHECK (subaccount_code ~ '^ACCT_[A-Za-z0-9]+$'),
  business_name text NOT NULL,
  bank_name text NOT NULL DEFAULT '',
  bank_code text NOT NULL DEFAULT '',
  account_number_masked text NOT NULL,
  account_name text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency IN ('NGN', 'GHS', 'KES', 'ZAR', 'USD')),
  status text NOT NULL DEFAULT 'verified' CHECK (status IN ('verified', 'disabled')),
  remote_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_at timestamptz NOT NULL,
  last_remote_check_at timestamptz NOT NULL,
  step_up_verified_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.merchant_payout_accounts
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
GRANT SELECT ON public.merchant_payout_accounts TO authenticated;
GRANT ALL ON public.merchant_payout_accounts TO service_role;
ALTER TABLE public.merchant_payout_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_payout_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_payout_accounts_owner_read ON public.merchant_payout_accounts;
CREATE POLICY merchant_payout_accounts_owner_read ON public.merchant_payout_accounts
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_accounts_subaccount_unique
  ON public.merchant_payout_accounts (lower(subaccount_code));
CREATE INDEX IF NOT EXISTS merchant_payout_accounts_status_idx
  ON public.merchant_payout_accounts (user_id, status);
DROP TRIGGER IF EXISTS trg_merchant_payout_accounts_updated ON public.merchant_payout_accounts;
CREATE TRIGGER trg_merchant_payout_accounts_updated
  BEFORE UPDATE ON public.merchant_payout_accounts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.merchant_payout_account_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_account_id uuid NOT NULL REFERENCES public.merchant_payout_accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('linked', 'changed', 'reverified', 'disabled')),
  actor_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  previous_subaccount_code text,
  new_subaccount_code text NOT NULL,
  previous_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  step_up_method text NOT NULL DEFAULT 'password',
  step_up_verified_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.merchant_payout_account_history
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
GRANT SELECT ON public.merchant_payout_account_history TO authenticated;
GRANT ALL ON public.merchant_payout_account_history TO service_role;
ALTER TABLE public.merchant_payout_account_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_payout_account_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_payout_account_history_owner_read ON public.merchant_payout_account_history;
CREATE POLICY merchant_payout_account_history_owner_read ON public.merchant_payout_account_history
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE INDEX IF NOT EXISTS merchant_payout_account_history_user_idx
  ON public.merchant_payout_account_history (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.selliboo_guard_payout_account_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $guard_payout_history$
BEGIN
  RAISE EXCEPTION 'Payout account history is append-only';
END;
$guard_payout_history$;
DROP TRIGGER IF EXISTS trg_merchant_payout_history_immutable ON public.merchant_payout_account_history;
CREATE TRIGGER trg_merchant_payout_history_immutable
  BEFORE UPDATE ON public.merchant_payout_account_history
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_payout_account_history();

CREATE TABLE IF NOT EXISTS public.merchant_security_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (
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
  ),
  title text NOT NULL,
  body text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.merchant_security_notifications
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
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
GRANT SELECT ON public.merchant_security_notifications TO authenticated;
GRANT UPDATE (read_at) ON public.merchant_security_notifications TO authenticated;
GRANT ALL ON public.merchant_security_notifications TO service_role;
ALTER TABLE public.merchant_security_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_security_notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_security_notifications_owner_read ON public.merchant_security_notifications;
CREATE POLICY merchant_security_notifications_owner_read ON public.merchant_security_notifications
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP POLICY IF EXISTS merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications;
CREATE POLICY merchant_security_notifications_owner_mark_read ON public.merchant_security_notifications
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE INDEX IF NOT EXISTS merchant_security_notifications_user_idx
  ON public.merchant_security_notifications (user_id, created_at DESC);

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

CREATE OR REPLACE FUNCTION public.selliboo_activate_merchant_payout_account(
  p_user_id uuid,
  p_actor_user_id uuid,
  p_subaccount_code text,
  p_business_name text,
  p_bank_name text,
  p_bank_code text,
  p_account_number_masked text,
  p_account_name text,
  p_currency text,
  p_step_up_verified_at timestamptz,
  p_remote_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $activate_merchant_payout$
DECLARE
  v_previous public.merchant_payout_accounts%ROWTYPE;
  v_account_id uuid;
  v_notification_id uuid;
  v_action text;
  v_now timestamptz := now();
BEGIN
  IF p_user_id IS NULL OR p_actor_user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'PAYOUT_ACTOR_MISMATCH';
  END IF;
  IF p_step_up_verified_at IS NULL
    OR p_step_up_verified_at > v_now + interval '30 seconds'
    OR p_step_up_verified_at < v_now - interval '5 minutes' THEN
    RAISE EXCEPTION 'PAYOUT_STEP_UP_EXPIRED';
  END IF;
  IF p_subaccount_code !~ '^ACCT_[A-Za-z0-9]+$'
    OR NULLIF(btrim(p_business_name), '') IS NULL
    OR NULLIF(btrim(p_account_number_masked), '') IS NULL
    OR p_currency NOT IN ('NGN', 'GHS', 'KES', 'ZAR', 'USD') THEN
    RAISE EXCEPTION 'PAYOUT_DETAILS_INVALID';
  END IF;
  IF COALESCE(p_remote_evidence->>'subaccount_code', '') IS DISTINCT FROM p_subaccount_code
    OR COALESCE(p_remote_evidence->>'active', '') <> 'true' THEN
    RAISE EXCEPTION 'PAYOUT_REMOTE_EVIDENCE_INVALID';
  END IF;

  SELECT * INTO v_previous
  FROM public.merchant_payout_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.merchant_payout_accounts
    WHERE lower(subaccount_code) = lower(p_subaccount_code)
      AND user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'PAYOUT_SUBACCOUNT_ALREADY_LINKED';
  END IF;

  INSERT INTO public.merchant_payout_accounts (
    user_id, provider, subaccount_code, business_name, bank_name, bank_code,
    account_number_masked, account_name, currency, status, remote_evidence,
    verified_at, last_remote_check_at, step_up_verified_at, created_at, updated_at
  ) VALUES (
    p_user_id, 'paystack', p_subaccount_code, btrim(p_business_name),
    btrim(p_bank_name), btrim(p_bank_code), p_account_number_masked,
    btrim(p_account_name), p_currency, 'verified', p_remote_evidence,
    v_now, v_now, p_step_up_verified_at, v_now, v_now
  )
  ON CONFLICT (user_id) DO UPDATE SET
    provider = 'paystack',
    subaccount_code = EXCLUDED.subaccount_code,
    business_name = EXCLUDED.business_name,
    bank_name = EXCLUDED.bank_name,
    bank_code = EXCLUDED.bank_code,
    account_number_masked = EXCLUDED.account_number_masked,
    account_name = EXCLUDED.account_name,
    currency = EXCLUDED.currency,
    status = 'verified',
    remote_evidence = EXCLUDED.remote_evidence,
    verified_at = EXCLUDED.verified_at,
    last_remote_check_at = EXCLUDED.last_remote_check_at,
    step_up_verified_at = EXCLUDED.step_up_verified_at,
    updated_at = v_now
  RETURNING id INTO v_account_id;

  v_action := CASE
    WHEN v_previous.id IS NULL THEN 'linked'
    WHEN lower(v_previous.subaccount_code) = lower(p_subaccount_code) THEN 'reverified'
    ELSE 'changed'
  END;

  INSERT INTO public.merchant_payout_account_history (
    payout_account_id, user_id, action, actor_user_id,
    previous_subaccount_code, new_subaccount_code, previous_details, verified_details,
    step_up_method, step_up_verified_at, created_at
  ) VALUES (
    v_account_id, p_user_id, v_action, p_actor_user_id,
    v_previous.subaccount_code, p_subaccount_code,
    CASE WHEN v_previous.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'subaccountCode', v_previous.subaccount_code,
      'businessName', v_previous.business_name,
      'bankName', v_previous.bank_name,
      'accountNumberMasked', v_previous.account_number_masked,
      'currency', v_previous.currency,
      'verifiedAt', v_previous.verified_at
    ) END,
    jsonb_build_object(
      'subaccountCode', p_subaccount_code,
      'businessName', btrim(p_business_name),
      'bankName', btrim(p_bank_name),
      'bankCode', btrim(p_bank_code),
      'accountNumberMasked', p_account_number_masked,
      'accountName', btrim(p_account_name),
      'currency', p_currency,
      'verifiedAt', v_now
    ),
    'password', p_step_up_verified_at, v_now
  );

  INSERT INTO public.merchant_security_notifications (
    user_id, kind, title, body, metadata, created_at
  ) VALUES (
    p_user_id, 'payout_account_changed', 'Payout account verified',
    'Your Paystack payout destination ending ' || right(regexp_replace(p_account_number_masked, '[^0-9]', '', 'g'), 4) || ' was verified and activated. If you did not make this change, contact Selliboo support immediately.',
    jsonb_build_object(
      'subaccountCode', p_subaccount_code,
      'accountNumberMasked', p_account_number_masked,
      'action', v_action,
      'verifiedAt', v_now
    ),
    v_now
  ) RETURNING id INTO v_notification_id;

  RETURN jsonb_build_object(
    'accountId', v_account_id,
    'notificationId', v_notification_id,
    'action', v_action,
    'verifiedAt', v_now
  );
END;
$activate_merchant_payout$;
REVOKE ALL ON FUNCTION public.selliboo_activate_merchant_payout_account(uuid, uuid, text, text, text, text, text, text, text, timestamptz, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_activate_merchant_payout_account(uuid, uuid, text, text, text, text, text, text, text, timestamptz, jsonb) TO service_role;
CREATE INDEX IF NOT EXISTS merchant_payout_account_history_actor_idx ON public.merchant_payout_account_history (actor_user_id);
CREATE INDEX IF NOT EXISTS merchant_payout_account_history_account_idx ON public.merchant_payout_account_history (payout_account_id);

CREATE TABLE IF NOT EXISTS public.tenant_order_records (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  order_key text NOT NULL,
  order_number integer,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  channel text NOT NULL DEFAULT 'Manual',
  status text NOT NULL DEFAULT 'awaiting',
  payment_status text NOT NULL DEFAULT 'pending',
  payment_reference text,
  total integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, order_key)
);
CREATE INDEX IF NOT EXISTS tenant_order_records_user_status_idx
  ON public.tenant_order_records (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS tenant_order_records_payref_idx
  ON public.tenant_order_records (payment_reference)
  WHERE payment_reference IS NOT NULL;
ALTER TABLE public.tenant_order_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_order_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_order_records_owner ON public.tenant_order_records;
CREATE POLICY tenant_order_records_owner ON public.tenant_order_records
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_order_records_version ON public.tenant_order_records;
CREATE TRIGGER trg_tenant_order_records_version
  BEFORE UPDATE ON public.tenant_order_records
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_payment_transactions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tx_key text NOT NULL,
  reference text,
  order_number integer,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT 'paystack',
  status text NOT NULL DEFAULT 'pending',
  settlement_status text NOT NULL DEFAULT 'pending',
  amount_gross integer NOT NULL DEFAULT 0,
  platform_fee integer NOT NULL DEFAULT 0,
  merchant_net integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'NGN',
  document_key text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, tx_key)
);
CREATE INDEX IF NOT EXISTS tenant_payment_transactions_ref_idx
  ON public.tenant_payment_transactions (reference)
  WHERE reference IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tenant_payment_transactions_provider_reference_unique
  ON public.tenant_payment_transactions (provider, lower(reference))
  WHERE reference IS NOT NULL AND btrim(reference) <> '';
CREATE INDEX IF NOT EXISTS tenant_payment_transactions_user_status_idx
  ON public.tenant_payment_transactions (user_id, status, created_at DESC);
ALTER TABLE public.tenant_payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_payment_transactions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_payment_transactions_owner ON public.tenant_payment_transactions;
CREATE POLICY tenant_payment_transactions_owner ON public.tenant_payment_transactions
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE OR REPLACE FUNCTION public.selliboo_guard_payment_order_relationship()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $guard_payment_order$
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
$guard_payment_order$;
DROP TRIGGER IF EXISTS trg_tenant_payment_order_relationship ON public.tenant_payment_transactions;
CREATE TRIGGER trg_tenant_payment_order_relationship
  BEFORE UPDATE ON public.tenant_payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_payment_order_relationship();
DROP TRIGGER IF EXISTS trg_tenant_payment_transactions_version ON public.tenant_payment_transactions;
CREATE TRIGGER trg_tenant_payment_transactions_version
  BEFORE UPDATE ON public.tenant_payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_customer_profiles (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  profile_key text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  channel text NOT NULL DEFAULT 'Manual',
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, profile_key)
);
CREATE INDEX IF NOT EXISTS tenant_customer_profiles_user_idx
  ON public.tenant_customer_profiles (user_id, updated_at DESC);
ALTER TABLE public.tenant_customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_customer_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_customer_profiles_owner ON public.tenant_customer_profiles;
CREATE POLICY tenant_customer_profiles_owner ON public.tenant_customer_profiles
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_customer_profiles_version ON public.tenant_customer_profiles;
CREATE TRIGGER trg_tenant_customer_profiles_version
  BEFORE UPDATE ON public.tenant_customer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_followup_rules (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  rule_id text NOT NULL,
  name text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, rule_id)
);
ALTER TABLE public.tenant_followup_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_followup_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_followup_rules_owner ON public.tenant_followup_rules;
CREATE POLICY tenant_followup_rules_owner ON public.tenant_followup_rules
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_followup_rules_version ON public.tenant_followup_rules;
CREATE TRIGGER trg_tenant_followup_rules_version
  BEFORE UPDATE ON public.tenant_followup_rules
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_followup_drafts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  draft_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  scheduled_for timestamptz,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, draft_id)
);
CREATE INDEX IF NOT EXISTS tenant_followup_drafts_user_status_idx
  ON public.tenant_followup_drafts (user_id, status, updated_at DESC);
ALTER TABLE public.tenant_followup_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_followup_drafts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_followup_drafts_owner ON public.tenant_followup_drafts;
CREATE POLICY tenant_followup_drafts_owner ON public.tenant_followup_drafts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_followup_drafts_version ON public.tenant_followup_drafts;
CREATE TRIGGER trg_tenant_followup_drafts_version
  BEFORE UPDATE ON public.tenant_followup_drafts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_followup_policies (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  samples_seeded boolean NOT NULL DEFAULT false,
  policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_followup_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_followup_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_followup_policies_owner ON public.tenant_followup_policies;
CREATE POLICY tenant_followup_policies_owner ON public.tenant_followup_policies
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_followup_policies_version ON public.tenant_followup_policies;
CREATE TRIGGER trg_tenant_followup_policies_version
  BEFORE UPDATE ON public.tenant_followup_policies
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_catalog_products (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  sku text,
  name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  price integer NOT NULL DEFAULT 0 CHECK (price >= 0),
  stock_qty integer,
  visible boolean NOT NULL DEFAULT true,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, product_id)
);
CREATE INDEX IF NOT EXISTS tenant_catalog_products_user_vis_idx
  ON public.tenant_catalog_products (user_id, visible, updated_at DESC);
ALTER TABLE public.tenant_catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_catalog_products FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_catalog_products_owner ON public.tenant_catalog_products;
CREATE POLICY tenant_catalog_products_owner ON public.tenant_catalog_products
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_catalog_products_version ON public.tenant_catalog_products;
CREATE TRIGGER trg_tenant_catalog_products_version
  BEFORE UPDATE ON public.tenant_catalog_products
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_catalog_meta (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  import_logs jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_catalog_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_catalog_meta FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_catalog_meta_owner ON public.tenant_catalog_meta;
CREATE POLICY tenant_catalog_meta_owner ON public.tenant_catalog_meta
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_catalog_meta_version ON public.tenant_catalog_meta;
CREATE TRIGGER trg_tenant_catalog_meta_version
  BEFORE UPDATE ON public.tenant_catalog_meta
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_inbox_threads (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id text NOT NULL,
  assigned_staff_id text,
  internal_note text NOT NULL DEFAULT '',
  customer_identity_id text REFERENCES public.tenant_external_contacts(id) ON DELETE SET NULL,
  provider text,
  asset_id text,
  provider_scoped_id text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, conversation_id)
);
ALTER TABLE public.tenant_inbox_threads
  ADD COLUMN IF NOT EXISTS customer_identity_id text REFERENCES public.tenant_external_contacts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS asset_id text,
  ADD COLUMN IF NOT EXISTS provider_scoped_id text;
CREATE INDEX IF NOT EXISTS tenant_inbox_threads_user_idx
  ON public.tenant_inbox_threads (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS tenant_inbox_threads_identity_idx
  ON public.tenant_inbox_threads (user_id, customer_identity_id)
  WHERE customer_identity_id IS NOT NULL;
ALTER TABLE public.tenant_inbox_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_inbox_threads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_inbox_threads_owner ON public.tenant_inbox_threads;
CREATE POLICY tenant_inbox_threads_owner ON public.tenant_inbox_threads
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_inbox_threads_version ON public.tenant_inbox_threads;
CREATE TRIGGER trg_tenant_inbox_threads_version
  BEFORE UPDATE ON public.tenant_inbox_threads
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_inbox_quick_replies (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reply_id text NOT NULL,
  shortcut text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, reply_id)
);
ALTER TABLE public.tenant_inbox_quick_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_inbox_quick_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_inbox_quick_replies_owner ON public.tenant_inbox_quick_replies;
CREATE POLICY tenant_inbox_quick_replies_owner ON public.tenant_inbox_quick_replies
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_inbox_quick_replies_version ON public.tenant_inbox_quick_replies;
CREATE TRIGGER trg_tenant_inbox_quick_replies_version
  BEFORE UPDATE ON public.tenant_inbox_quick_replies
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_inbox_staff (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  staff_id text NOT NULL,
  name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'agent',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, staff_id)
);
ALTER TABLE public.tenant_inbox_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_inbox_staff FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_tenant_inbox_staff_version ON public.tenant_inbox_staff;
CREATE TRIGGER trg_tenant_inbox_staff_version
  BEFORE UPDATE ON public.tenant_inbox_staff
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_inbox_suggested_replies (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, conversation_id)
);
ALTER TABLE public.tenant_inbox_suggested_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_inbox_suggested_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_inbox_suggested_replies_owner ON public.tenant_inbox_suggested_replies;
CREATE POLICY tenant_inbox_suggested_replies_owner ON public.tenant_inbox_suggested_replies
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_inbox_suggested_replies_version ON public.tenant_inbox_suggested_replies;
CREATE TRIGGER trg_tenant_inbox_suggested_replies_version
  BEFORE UPDATE ON public.tenant_inbox_suggested_replies
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_social_leads (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  lead_id text NOT NULL,
  platform text NOT NULL,
  comment_id text NOT NULL,
  post_id text NOT NULL DEFAULT '',
  author_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform, comment_id)
);
CREATE INDEX IF NOT EXISTS tenant_social_leads_user_created_idx
  ON public.tenant_social_leads (user_id, created_at DESC);
ALTER TABLE public.tenant_social_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_social_leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_social_leads_owner ON public.tenant_social_leads;
CREATE POLICY tenant_social_leads_owner ON public.tenant_social_leads
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_social_leads_version ON public.tenant_social_leads;
CREATE TRIGGER trg_tenant_social_leads_version
  BEFORE UPDATE ON public.tenant_social_leads
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_social_leads_meta (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  suppressed_noise_count integer NOT NULL DEFAULT 0 CHECK (suppressed_noise_count >= 0),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_social_leads_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_social_leads_meta FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_social_leads_meta_owner ON public.tenant_social_leads_meta;
CREATE POLICY tenant_social_leads_meta_owner ON public.tenant_social_leads_meta
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_social_leads_meta_version ON public.tenant_social_leads_meta;
CREATE TRIGGER trg_tenant_social_leads_meta_version
  BEFORE UPDATE ON public.tenant_social_leads_meta
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_social_content_posts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  post_id text NOT NULL,
  kind text NOT NULL DEFAULT 'authored' CHECK (kind IN ('authored', 'synced')),
  status text NOT NULL DEFAULT 'draft',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, post_id)
);
CREATE INDEX IF NOT EXISTS tenant_social_content_posts_user_idx
  ON public.tenant_social_content_posts (user_id, kind, updated_at DESC);
ALTER TABLE public.tenant_social_content_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_social_content_posts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_social_content_posts_owner ON public.tenant_social_content_posts;
CREATE POLICY tenant_social_content_posts_owner ON public.tenant_social_content_posts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_social_content_posts_version ON public.tenant_social_content_posts;
CREATE TRIGGER trg_tenant_social_content_posts_version
  BEFORE UPDATE ON public.tenant_social_content_posts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_social_content_meta (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_synced_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_social_content_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_social_content_meta FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_social_content_meta_owner ON public.tenant_social_content_meta;
CREATE POLICY tenant_social_content_meta_owner ON public.tenant_social_content_meta
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_social_content_meta_version ON public.tenant_social_content_meta;
CREATE TRIGGER trg_tenant_social_content_meta_version
  BEFORE UPDATE ON public.tenant_social_content_meta
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.tenant_insights_snapshots (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_ai_brief jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenant_insights_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_insights_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_insights_snapshots_owner ON public.tenant_insights_snapshots;
CREATE POLICY tenant_insights_snapshots_owner ON public.tenant_insights_snapshots
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_insights_snapshots_version ON public.tenant_insights_snapshots;
CREATE TRIGGER trg_tenant_insights_snapshots_version
  BEFORE UPDATE ON public.tenant_insights_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_analytics_totals (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  store_views bigint NOT NULL DEFAULT 0,
  product_views bigint NOT NULL DEFAULT 0,
  add_to_bags bigint NOT NULL DEFAULT 0,
  checkout_starts bigint NOT NULL DEFAULT 0,
  purchases bigint NOT NULL DEFAULT 0,
  revenue bigint NOT NULL DEFAULT 0,
  product_view_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.storefront_analytics_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_analytics_totals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_analytics_totals_owner ON public.storefront_analytics_totals;
CREATE POLICY storefront_analytics_totals_owner ON public.storefront_analytics_totals
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_analytics_totals_version ON public.storefront_analytics_totals;
CREATE TRIGGER trg_storefront_analytics_totals_version
  BEFORE UPDATE ON public.storefront_analytics_totals
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_analytics_daily (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  day_key date NOT NULL,
  store_views bigint NOT NULL DEFAULT 0,
  product_views bigint NOT NULL DEFAULT 0,
  add_to_bags bigint NOT NULL DEFAULT 0,
  checkout_starts bigint NOT NULL DEFAULT 0,
  purchases bigint NOT NULL DEFAULT 0,
  revenue bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, day_key)
);
CREATE INDEX IF NOT EXISTS storefront_analytics_daily_day_idx
  ON public.storefront_analytics_daily (day_key DESC);
ALTER TABLE public.storefront_analytics_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_analytics_daily FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_analytics_daily_owner ON public.storefront_analytics_daily;
CREATE POLICY storefront_analytics_daily_owner ON public.storefront_analytics_daily
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_analytics_daily_version ON public.storefront_analytics_daily;
CREATE TRIGGER trg_storefront_analytics_daily_version
  BEFORE UPDATE ON public.storefront_analytics_daily
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_abandoned_bags (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storefront_slug text REFERENCES public.tenant_storefronts(slug) ON DELETE SET NULL,
  customer_phone text NOT NULL DEFAULT '',
  phone_tail text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'recovered', 'dismissed')),
  recovery_draft_id text,
  total integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS storefront_abandoned_bags_user_status_idx
  ON public.storefront_abandoned_bags (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS storefront_abandoned_bags_phone_tail_idx
  ON public.storefront_abandoned_bags (user_id, phone_tail)
  WHERE status = 'open';
ALTER TABLE public.storefront_abandoned_bags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_abandoned_bags FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_abandoned_bags_owner ON public.storefront_abandoned_bags;
CREATE POLICY storefront_abandoned_bags_owner ON public.storefront_abandoned_bags
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_abandoned_bags_version ON public.storefront_abandoned_bags;
CREATE TRIGGER trg_storefront_abandoned_bags_version
  BEFORE UPDATE ON public.storefront_abandoned_bags
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Metadata index for binary media files stored in Supabase Storage (media only!)
CREATE TABLE IF NOT EXISTS public.tenant_media_assets (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('inbox', 'catalog')),
  kind text NOT NULL DEFAULT 'file' CHECK (kind IN ('image', 'video', 'file')),
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  storage_bucket text NOT NULL DEFAULT 'oja-storefronts',
  storage_key text NOT NULL UNIQUE,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenant_media_assets_user_scope_idx
  ON public.tenant_media_assets (user_id, scope, created_at DESC);
ALTER TABLE public.tenant_media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_media_assets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_media_assets_owner ON public.tenant_media_assets;
CREATE POLICY tenant_media_assets_owner ON public.tenant_media_assets
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_media_assets_version ON public.tenant_media_assets;
CREATE TRIGGER trg_tenant_media_assets_version
  BEFORE UPDATE ON public.tenant_media_assets
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- ============================================================================
-- 2. Meta Platform Capabilities, Vault, Ads Hierarchy & Leads (28 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.meta_asset_registry (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  asset_id text NOT NULL,
  asset_type text NOT NULL,
  provider text NOT NULL,
  name text NOT NULL DEFAULT '',
  handle text DEFAULT '',
  parent_business_id text,
  linked_page_id text,
  tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  declined_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  selected boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'discovered',
  coexistence_mode boolean NOT NULL DEFAULT false,
  verified_name text,
  quality_rating text,
  currency text,
  timezone_name text,
  api_version text NOT NULL DEFAULT 'v21.0',
  last_error_code text,
  last_error_message text,
  token_expires_at timestamptz,
  last_checked_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, asset_type, asset_id)
);
ALTER TABLE public.meta_asset_registry ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_asset_registry_user_type_asset_uidx
  ON public.meta_asset_registry (user_id, asset_type, asset_id);
CREATE INDEX IF NOT EXISTS meta_asset_registry_asset_lookup_idx
  ON public.meta_asset_registry (asset_type, asset_id) WHERE selected = true;
ALTER TABLE public.meta_asset_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_asset_registry FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_asset_registry_owner ON public.meta_asset_registry;
CREATE POLICY meta_asset_registry_owner ON public.meta_asset_registry
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_asset_registry_version ON public.meta_asset_registry;
CREATE TRIGGER trg_meta_asset_registry_version
  BEFORE UPDATE ON public.meta_asset_registry
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Server-only encrypted token vault: denied to all browser clients via RLS
CREATE TABLE IF NOT EXISTS public.meta_token_vault (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL,
  asset_id text NOT NULL,
  encrypted_token text NOT NULL,
  token_expires_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider, asset_id)
);
ALTER TABLE public.meta_token_vault ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_token_vault_user_prov_asset_uidx
  ON public.meta_token_vault (user_id, provider, asset_id);
ALTER TABLE public.meta_token_vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_token_vault FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_token_vault_deny_client ON public.meta_token_vault;
CREATE POLICY meta_token_vault_deny_client ON public.meta_token_vault
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_meta_token_vault_version ON public.meta_token_vault;
CREATE TRIGGER trg_meta_token_vault_version
  BEFORE UPDATE ON public.meta_token_vault
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Server-only OAuth discovery sessions holding encrypted temporary unconfirmed tokens
CREATE TABLE IF NOT EXISTS public.meta_discovery_sessions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired')),
  meta_user_id text,
  businesses jsonb NOT NULL DEFAULT '[]'::jsonb,
  assets jsonb NOT NULL DEFAULT '[]'::jsonb,
  encrypted_asset_tokens jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_discovery_sessions_user_status_idx
  ON public.meta_discovery_sessions (user_id, status, expires_at DESC);
ALTER TABLE public.meta_discovery_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_discovery_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_discovery_sessions_deny_client ON public.meta_discovery_sessions;
CREATE POLICY meta_discovery_sessions_deny_client ON public.meta_discovery_sessions
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_meta_discovery_sessions_version ON public.meta_discovery_sessions;
CREATE TRIGGER trg_meta_discovery_sessions_version
  BEFORE UPDATE ON public.meta_discovery_sessions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_grants (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL,
  asset_id text NOT NULL,
  granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  declined_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  feature_approvals jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider, asset_id)
);
ALTER TABLE public.meta_grants ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_grants_user_prov_asset_uidx
  ON public.meta_grants (user_id, provider, asset_id);
ALTER TABLE public.meta_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_grants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_grants_owner ON public.meta_grants;
CREATE POLICY meta_grants_owner ON public.meta_grants
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_grants_version ON public.meta_grants;
CREATE TRIGGER trg_meta_grants_version
  BEFORE UPDATE ON public.meta_grants
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_subscription_state (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  asset_id text NOT NULL,
  asset_type text NOT NULL,
  subscribed_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  healthy boolean NOT NULL DEFAULT false,
  last_webhook_at timestamptz,
  last_error text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, asset_type, asset_id)
);
ALTER TABLE public.meta_subscription_state ADD COLUMN IF NOT EXISTS payload jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.meta_subscription_state ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_subscription_state_uidx
  ON public.meta_subscription_state (user_id, asset_type, asset_id);
ALTER TABLE public.meta_subscription_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_subscription_state FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_subscription_state_owner ON public.meta_subscription_state;
CREATE POLICY meta_subscription_state_owner ON public.meta_subscription_state
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_subscription_state_version ON public.meta_subscription_state;
CREATE TRIGGER trg_meta_subscription_state_version
  BEFORE UPDATE ON public.meta_subscription_state
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_webhook_alerts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  asset_id text NOT NULL DEFAULT '',
  asset_type text NOT NULL DEFAULT '',
  severity text NOT NULL DEFAULT 'warning',
  code text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_webhook_alerts_user_idx
  ON public.meta_webhook_alerts (user_id, created_at DESC);
ALTER TABLE public.meta_webhook_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_webhook_alerts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_webhook_alerts_owner ON public.meta_webhook_alerts;
CREATE POLICY meta_webhook_alerts_owner ON public.meta_webhook_alerts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_webhook_alerts_version ON public.meta_webhook_alerts;
CREATE TRIGGER trg_meta_webhook_alerts_version
  BEFORE UPDATE ON public.meta_webhook_alerts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_linked_identity (
  id text PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  meta_user_id text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  email text,
  email_declined boolean NOT NULL DEFAULT false,
  avatar_url text,
  linked_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_linked_identity ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_linked_identity_meta_uidx
  ON public.meta_linked_identity (meta_user_id);
ALTER TABLE public.meta_linked_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_linked_identity FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_linked_identity_owner ON public.meta_linked_identity;
CREATE POLICY meta_linked_identity_owner ON public.meta_linked_identity
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_linked_identity_version ON public.meta_linked_identity;
CREATE TRIGGER trg_meta_linked_identity_version
  BEFORE UPDATE ON public.meta_linked_identity
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_contact_identities (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL,
  asset_id text NOT NULL,
  scoped_user_id text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  username text,
  avatar_url text,
  profile_access_available boolean NOT NULL DEFAULT false,
  cached_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_contact_identities ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_contact_identities ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS meta_contact_scoped_uidx
  ON public.meta_contact_identities (user_id, provider, asset_id, scoped_user_id);
ALTER TABLE public.meta_contact_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_contact_identities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_contact_identities_owner ON public.meta_contact_identities;
CREATE POLICY meta_contact_identities_owner ON public.meta_contact_identities
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_contact_identities_version ON public.meta_contact_identities;
CREATE TRIGGER trg_meta_contact_identities_version
  BEFORE UPDATE ON public.meta_contact_identities
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_human_agent_replies (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id text NOT NULL,
  asset_id text NOT NULL,
  provider text NOT NULL,
  agent_user_id text NOT NULL,
  agent_label text NOT NULL DEFAULT '',
  support_reason text NOT NULL,
  message_preview text NOT NULL DEFAULT '',
  delivery_status text NOT NULL,
  remote_message_id text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_human_agent_replies ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS meta_human_agent_replies_user_idx
  ON public.meta_human_agent_replies (user_id, created_at DESC);
ALTER TABLE public.meta_human_agent_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_human_agent_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_human_agent_replies_owner ON public.meta_human_agent_replies;
CREATE POLICY meta_human_agent_replies_owner ON public.meta_human_agent_replies
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));

CREATE TABLE IF NOT EXISTS public.meta_scheduled_posts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  post_id text NOT NULL,
  caption text NOT NULL DEFAULT '',
  media_type text NOT NULL DEFAULT 'text',
  media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  targets jsonb NOT NULL DEFAULT '[]'::jsonb,
  mention_page_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  scheduled_for timestamptz NOT NULL,
  timezone text NOT NULL DEFAULT 'Africa/Lagos',
  status text NOT NULL DEFAULT 'scheduled',
  attempt_count integer NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  last_error text,
  channel_results jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
ALTER TABLE public.meta_scheduled_posts ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_scheduled_posts_idem_uidx
  ON public.meta_scheduled_posts (user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS meta_scheduled_posts_due_idx
  ON public.meta_scheduled_posts (status, scheduled_for ASC);
ALTER TABLE public.meta_scheduled_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_scheduled_posts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_scheduled_posts_owner ON public.meta_scheduled_posts;
CREATE POLICY meta_scheduled_posts_owner ON public.meta_scheduled_posts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_scheduled_posts_version ON public.meta_scheduled_posts;
CREATE TRIGGER trg_meta_scheduled_posts_version
  BEFORE UPDATE ON public.meta_scheduled_posts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_page_mentions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  page_name text NOT NULL DEFAULT '',
  mention_post_id text NOT NULL,
  author_name text NOT NULL DEFAULT '',
  author_id text,
  message text NOT NULL DEFAULT '',
  permalink_url text,
  replied boolean NOT NULL DEFAULT false,
  reply_message text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, page_id, mention_post_id)
);
ALTER TABLE public.meta_page_mentions ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_page_mentions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS meta_page_mentions_uidx
  ON public.meta_page_mentions (user_id, page_id, mention_post_id);
ALTER TABLE public.meta_page_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_page_mentions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_page_mentions_owner ON public.meta_page_mentions;
CREATE POLICY meta_page_mentions_owner ON public.meta_page_mentions
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_page_mentions_version ON public.meta_page_mentions;
CREATE TRIGGER trg_meta_page_mentions_version
  BEFORE UPDATE ON public.meta_page_mentions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_lead_forms (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  page_name text NOT NULL DEFAULT '',
  form_id text NOT NULL,
  form_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ACTIVE',
  leads_count integer NOT NULL DEFAULT 0,
  subscribed boolean NOT NULL DEFAULT false,
  retention_notice_confirmed boolean NOT NULL DEFAULT false,
  field_mappings jsonb NOT NULL DEFAULT '[]'::jsonb,
  sync_cursor text,
  last_synced_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, form_id)
);
ALTER TABLE public.meta_lead_forms ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_lead_forms_user_form_uidx
  ON public.meta_lead_forms (user_id, form_id);
ALTER TABLE public.meta_lead_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_lead_forms FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_lead_forms_owner ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_owner ON public.meta_lead_forms
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_lead_forms_version ON public.meta_lead_forms;
CREATE TRIGGER trg_meta_lead_forms_version
  BEFORE UPDATE ON public.meta_lead_forms
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_paid_leads (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'instant_form',
  page_id text NOT NULL,
  form_id text NOT NULL,
  form_name text NOT NULL DEFAULT '',
  leadgen_id text NOT NULL,
  ad_id text,
  ad_name text,
  campaign_id text,
  campaign_name text,
  full_name text NOT NULL DEFAULT '',
  encrypted_contact_payload text NOT NULL,
  contact_preview jsonb NOT NULL DEFAULT '{}'::jsonb,
  answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  marketing_consent_granted boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'new',
  customer_id text,
  order_number integer,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, leadgen_id)
);
ALTER TABLE public.meta_paid_leads ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_paid_leads_user_leadgen_uidx
  ON public.meta_paid_leads (user_id, leadgen_id);
CREATE INDEX IF NOT EXISTS meta_paid_leads_user_status_idx
  ON public.meta_paid_leads (user_id, status, created_at DESC);
ALTER TABLE public.meta_paid_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_paid_leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_paid_leads_owner ON public.meta_paid_leads;
CREATE POLICY meta_paid_leads_owner ON public.meta_paid_leads
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_paid_leads_version ON public.meta_paid_leads;
CREATE TRIGGER trg_meta_paid_leads_version
  BEFORE UPDATE ON public.meta_paid_leads
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_utility_templates (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  name text NOT NULL,
  language text NOT NULL DEFAULT 'en_US',
  category text NOT NULL DEFAULT 'UTILITY',
  status text NOT NULL DEFAULT 'PENDING',
  body_text text NOT NULL,
  example_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  button_label text,
  button_url_pattern text,
  meta_template_id text,
  rejection_reason text,
  source text NOT NULL DEFAULT 'custom',
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, page_id, name, language)
);
CREATE UNIQUE INDEX IF NOT EXISTS meta_utility_templates_uidx
  ON public.meta_utility_templates (user_id, page_id, name, language);
ALTER TABLE public.meta_utility_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_utility_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_utility_templates_owner ON public.meta_utility_templates;
CREATE POLICY meta_utility_templates_owner ON public.meta_utility_templates
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_utility_templates_version ON public.meta_utility_templates;
CREATE TRIGGER trg_meta_utility_templates_version
  BEFORE UPDATE ON public.meta_utility_templates
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_notification_rules (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  trigger text NOT NULL,
  provider text NOT NULL,
  template_name text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  require_explicit_consent boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, trigger, provider)
);
ALTER TABLE public.meta_notification_rules ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_notification_rules_uidx
  ON public.meta_notification_rules (user_id, trigger, provider);
ALTER TABLE public.meta_notification_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_notification_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_notification_rules_owner ON public.meta_notification_rules;
CREATE POLICY meta_notification_rules_owner ON public.meta_notification_rules
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_notification_rules_version ON public.meta_notification_rules;
CREATE TRIGGER trg_meta_notification_rules_version
  BEFORE UPDATE ON public.meta_notification_rules
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_consent_records (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel text NOT NULL,
  contact_key text NOT NULL,
  purpose text NOT NULL,
  source text NOT NULL DEFAULT '',
  granted boolean NOT NULL DEFAULT false,
  opted_out_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, channel, contact_key, purpose)
);
ALTER TABLE public.meta_consent_records ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_consent_records_uidx
  ON public.meta_consent_records (user_id, channel, contact_key, purpose);
ALTER TABLE public.meta_consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_consent_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_consent_records_owner ON public.meta_consent_records;
CREATE POLICY meta_consent_records_owner ON public.meta_consent_records
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_consent_records_version ON public.meta_consent_records;
CREATE TRIGGER trg_meta_consent_records_version
  BEFORE UPDATE ON public.meta_consent_records
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_insight_snapshots (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform text NOT NULL,
  asset_id text NOT NULL,
  metric_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_insight_snapshots ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_insight_snapshots ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS meta_insight_snapshots_user_idx
  ON public.meta_insight_snapshots (user_id, platform, asset_id, fetched_at DESC);
ALTER TABLE public.meta_insight_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_insight_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_insight_snapshots_owner ON public.meta_insight_snapshots;
CREATE POLICY meta_insight_snapshots_owner ON public.meta_insight_snapshots
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));

CREATE TABLE IF NOT EXISTS public.meta_ad_accounts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ad_account_id text NOT NULL,
  name text NOT NULL,
  business_id text,
  business_name text,
  currency text NOT NULL DEFAULT 'NGN',
  timezone_name text NOT NULL DEFAULT 'Africa/Lagos',
  account_status integer NOT NULL DEFAULT 1,
  disable_reason integer,
  spend_cap_minor bigint,
  amount_spent_minor bigint,
  balance_minor bigint,
  min_daily_budget_minor bigint,
  is_prepay_account boolean,
  funding_source_display text,
  funding_source_type integer,
  has_payment_method boolean,
  last_synced_at timestamptz,
  access_tier text NOT NULL DEFAULT 'development',
  selected boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, ad_account_id)
);
ALTER TABLE public.meta_ad_accounts ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_ad_accounts_user_acct_uidx
  ON public.meta_ad_accounts (user_id, ad_account_id);
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_ad_accounts_owner ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_owner ON public.meta_ad_accounts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_ad_accounts_version ON public.meta_ad_accounts;
CREATE TRIGGER trg_meta_ad_accounts_version
  BEFORE UPDATE ON public.meta_ad_accounts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_ad_campaigns (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ad_account_id text NOT NULL,
  page_id text NOT NULL,
  meta_campaign_id text,
  name text NOT NULL,
  objective text NOT NULL,
  special_ad_categories jsonb NOT NULL DEFAULT '[]'::jsonb,
  daily_budget_minor bigint NOT NULL DEFAULT 0 CHECK (daily_budget_minor >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  status text NOT NULL DEFAULT 'PAUSED',
  spend_minor bigint NOT NULL DEFAULT 0 CHECK (spend_minor >= 0),
  impressions bigint NOT NULL DEFAULT 0,
  clicks bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meta_ad_campaigns_account_fk
    FOREIGN KEY (user_id, ad_account_id)
    REFERENCES public.meta_ad_accounts (user_id, ad_account_id)
    ON DELETE CASCADE
);
ALTER TABLE public.meta_ad_campaigns ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS meta_ad_campaigns_user_acct_idx
  ON public.meta_ad_campaigns (user_id, ad_account_id, created_at DESC);
ALTER TABLE public.meta_ad_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_campaigns FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_meta_ad_campaigns_version ON public.meta_ad_campaigns;
CREATE TRIGGER trg_meta_ad_campaigns_version
  BEFORE UPDATE ON public.meta_ad_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_ad_sets (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id text NOT NULL REFERENCES public.meta_ad_campaigns(id) ON DELETE CASCADE,
  ad_account_id text NOT NULL,
  meta_ad_set_id text,
  name text NOT NULL,
  daily_budget_minor bigint NOT NULL DEFAULT 0 CHECK (daily_budget_minor >= 0),
  optimization_goal text NOT NULL DEFAULT 'CONVERSATIONS',
  billing_event text NOT NULL DEFAULT 'IMPRESSIONS',
  targeting_summary text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'PAUSED',
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_ad_sets ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS meta_ad_sets_user_campaign_idx
  ON public.meta_ad_sets (user_id, campaign_id);
ALTER TABLE public.meta_ad_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_sets FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_meta_ad_sets_version ON public.meta_ad_sets;
CREATE TRIGGER trg_meta_ad_sets_version
  BEFORE UPDATE ON public.meta_ad_sets
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_ads (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ad_set_id text NOT NULL REFERENCES public.meta_ad_sets(id) ON DELETE CASCADE,
  campaign_id text NOT NULL REFERENCES public.meta_ad_campaigns(id) ON DELETE CASCADE,
  ad_account_id text NOT NULL,
  page_id text NOT NULL,
  instagram_actor_id text,
  meta_ad_id text,
  name text NOT NULL,
  headline text NOT NULL DEFAULT '',
  primary_text text NOT NULL DEFAULT '',
  destination_url text NOT NULL DEFAULT '',
  media_url text,
  partnership_content_id text,
  status text NOT NULL DEFAULT 'PAUSED',
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_ads ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS meta_ads_user_adset_idx
  ON public.meta_ads (user_id, ad_set_id);
ALTER TABLE public.meta_ads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ads FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_meta_ads_version ON public.meta_ads;
CREATE TRIGGER trg_meta_ads_version
  BEFORE UPDATE ON public.meta_ads
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Immutable ad mutation audit trail (append-only for authenticated users)
CREATE TABLE IF NOT EXISTS public.meta_ad_actions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id text NOT NULL,
  actor_email text NOT NULL DEFAULT '',
  ad_account_id text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  action text NOT NULL,
  before_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  confirmed_spend_modal boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_ad_actions ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS meta_ad_actions_user_created_idx
  ON public.meta_ad_actions (user_id, created_at DESC);
ALTER TABLE public.meta_ad_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_actions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_ad_actions_owner ON public.meta_ad_actions;
DROP POLICY IF EXISTS meta_ad_actions_owner_read ON public.meta_ad_actions;
CREATE POLICY meta_ad_actions_owner_read ON public.meta_ad_actions
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));

CREATE TABLE IF NOT EXISTS public.meta_partnership_grants (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  brand_page_id text NOT NULL,
  brand_page_name text NOT NULL DEFAULT '',
  creator_handle text NOT NULL DEFAULT '',
  creator_id text NOT NULL DEFAULT '',
  content_id text NOT NULL,
  permalink_url text,
  caption_preview text NOT NULL DEFAULT '',
  allowlist_status text NOT NULL DEFAULT 'not_allowlisted',
  grant_status text NOT NULL DEFAULT 'pending',
  requested_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, brand_page_id, content_id)
);
ALTER TABLE public.meta_partnership_grants ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_partnership_grants_uidx
  ON public.meta_partnership_grants (user_id, brand_page_id, content_id);
ALTER TABLE public.meta_partnership_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_partnership_grants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_partnership_grants_owner ON public.meta_partnership_grants;
CREATE POLICY meta_partnership_grants_owner ON public.meta_partnership_grants
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_partnership_grants_version ON public.meta_partnership_grants;
CREATE TRIGGER trg_meta_partnership_grants_version
  BEFORE UPDATE ON public.meta_partnership_grants
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_conversion_configs (
  id text PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  instagram_account_id text NOT NULL,
  dataset_id text NOT NULL,
  test_event_code text,
  test_mode boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT false,
  lawful_consent_basis_confirmed boolean NOT NULL DEFAULT false,
  mappings jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_conversion_configs ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_conversion_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_conversion_configs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_conversion_configs_owner ON public.meta_conversion_configs;
CREATE POLICY meta_conversion_configs_owner ON public.meta_conversion_configs
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_conversion_configs_version ON public.meta_conversion_configs;
CREATE TRIGGER trg_meta_conversion_configs_version
  BEFORE UPDATE ON public.meta_conversion_configs
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_conversion_outbox (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  event_name text NOT NULL,
  order_id text,
  order_number integer,
  dataset_id text NOT NULL,
  page_id text NOT NULL,
  psid_or_igsid_masked text NOT NULL DEFAULT '',
  value_ngn integer,
  currency text NOT NULL DEFAULT 'NGN',
  test_mode boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  fbtrace_id text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, event_id)
);
ALTER TABLE public.meta_conversion_outbox ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS meta_conversion_event_uidx
  ON public.meta_conversion_outbox (user_id, event_id);
ALTER TABLE public.meta_conversion_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_conversion_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_conversion_outbox_owner ON public.meta_conversion_outbox;
CREATE POLICY meta_conversion_outbox_owner ON public.meta_conversion_outbox
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_conversion_outbox_version ON public.meta_conversion_outbox;
CREATE TRIGGER trg_meta_conversion_outbox_version
  BEFORE UPDATE ON public.meta_conversion_outbox
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_deletion_requests (
  id text PRIMARY KEY,
  confirmation_code text UNIQUE NOT NULL,
  meta_user_id text NOT NULL,
  user_id text,
  source text NOT NULL DEFAULT 'meta_signed_callback',
  status text NOT NULL DEFAULT 'completed',
  purged_domains jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
ALTER TABLE public.meta_deletion_requests ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_deletion_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_deletion_requests_admin ON public.meta_deletion_requests;
CREATE POLICY meta_deletion_requests_admin ON public.meta_deletion_requests
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()) OR (user_id IS NOT NULL AND user_id = (SELECT auth.uid())::text));

CREATE TABLE IF NOT EXISTS public.meta_approval_registry (
  capability_code text PRIMARY KEY,
  capability_index integer NOT NULL,
  code_review_status text NOT NULL DEFAULT 'verified',
  external_meta_status text NOT NULL DEFAULT 'pending_review',
  sanitized_test_asset_alias text NOT NULL DEFAULT '',
  build_sha text NOT NULL DEFAULT '',
  ui_verified boolean NOT NULL DEFAULT false,
  server_gate_verified boolean NOT NULL DEFAULT false,
  positive_test_passed boolean NOT NULL DEFAULT false,
  negative_test_passed boolean NOT NULL DEFAULT false,
  evidence_ready boolean NOT NULL DEFAULT false,
  reviewer_notes text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_approval_registry ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.meta_approval_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_approval_registry FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_approval_registry_admin ON public.meta_approval_registry;
CREATE POLICY meta_approval_registry_admin ON public.meta_approval_registry
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_approval_registry_version ON public.meta_approval_registry;
CREATE TRIGGER trg_meta_approval_registry_version
  BEFORE UPDATE ON public.meta_approval_registry
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.meta_rate_limit_snapshots (
  id text PRIMARY KEY DEFAULT 'global',
  call_count_pct numeric(6,2) NOT NULL DEFAULT 0,
  total_cpu_time_pct numeric(6,2) NOT NULL DEFAULT 0,
  total_time_pct numeric(6,2) NOT NULL DEFAULT 0,
  ad_account_util_pct numeric(6,2) NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_rate_limit_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_rate_limit_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS meta_rate_limit_snapshots_admin ON public.meta_rate_limit_snapshots;
CREATE POLICY meta_rate_limit_snapshots_admin ON public.meta_rate_limit_snapshots
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_meta_rate_limit_snapshots_version ON public.meta_rate_limit_snapshots;
CREATE TRIGGER trg_meta_rate_limit_snapshots_version
  BEFORE UPDATE ON public.meta_rate_limit_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- ============================================================================
-- 3. Enterprise Control Plane, Billing Plans, Governance & Audits (13 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tenant_workspaces (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  domain text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domain)
);
ALTER TABLE public.tenant_workspaces ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS tenant_workspaces_domain_idx
  ON public.tenant_workspaces (domain, updated_at DESC);
ALTER TABLE public.tenant_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_workspaces FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_workspaces_owner ON public.tenant_workspaces;
CREATE POLICY tenant_workspaces_owner ON public.tenant_workspaces
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_tenant_workspaces_version ON public.tenant_workspaces;
CREATE TRIGGER trg_tenant_workspaces_version
  BEFORE UPDATE ON public.tenant_workspaces
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_plans (
  id text PRIMARY KEY CHECK (id IN ('free', 'starter', 'growth', 'pro')),
  name text NOT NULL,
  price integer NOT NULL DEFAULT 0 CHECK (price >= 0),
  ad_days integer NOT NULL DEFAULT 0 CHECK (ad_days >= 0),
  monthly_credits integer NOT NULL DEFAULT 250 CHECK (monthly_credits >= 0),
  tagline text NOT NULL DEFAULT '',
  audience text NOT NULL DEFAULT '',
  seats text NOT NULL DEFAULT '',
  channels_summary text NOT NULL DEFAULT '',
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  topup_packs jsonb NOT NULL DEFAULT '[]'::jsonb,
  promos jsonb NOT NULL DEFAULT '[]'::jsonb,
  highlight boolean NOT NULL DEFAULT false,
  updated_by text DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_plans ADD COLUMN IF NOT EXISTS updated_by text DEFAULT '';
ALTER TABLE public.platform_plans ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.platform_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_plans_read ON public.platform_plans;
CREATE POLICY platform_plans_read ON public.platform_plans
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS platform_plans_admin_write ON public.platform_plans;
CREATE POLICY platform_plans_admin_write ON public.platform_plans
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_platform_plans_version ON public.platform_plans;
CREATE TRIGGER trg_platform_plans_version
  BEFORE UPDATE ON public.platform_plans
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_topup_packs (
  id text PRIMARY KEY CHECK (id IN ('pack_500', 'pack_2000', 'pack_5000')),
  label text NOT NULL,
  price_ngn integer NOT NULL CHECK (price_ngn >= 0),
  credits integer NOT NULL CHECK (credits > 0),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_topup_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_topup_packs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_topup_packs_read ON public.platform_topup_packs;
CREATE POLICY platform_topup_packs_read ON public.platform_topup_packs
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS platform_topup_packs_admin_write ON public.platform_topup_packs;
CREATE POLICY platform_topup_packs_admin_write ON public.platform_topup_packs
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_platform_topup_packs_version ON public.platform_topup_packs;
CREATE TRIGGER trg_platform_topup_packs_version
  BEFORE UPDATE ON public.platform_topup_packs
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_subscription_promos (
  id text PRIMARY KEY,
  code text NOT NULL,
  discount_percent integer NOT NULL CHECK (discount_percent BETWEEN 1 AND 100),
  max_uses integer,
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_subscription_promos_code_uidx
  ON public.platform_subscription_promos (upper(trim(code)));
ALTER TABLE public.platform_subscription_promos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_subscription_promos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_subscription_promos_admin ON public.platform_subscription_promos;
CREATE POLICY platform_subscription_promos_admin ON public.platform_subscription_promos
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_platform_subscription_promos_version ON public.platform_subscription_promos;
CREATE TRIGGER trg_platform_subscription_promos_version
  BEFORE UPDATE ON public.platform_subscription_promos
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'global' CHECK (id = 'global'),
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT '',
  disable_new_signups boolean NOT NULL DEFAULT false,
  pause_ai_auto_replies boolean NOT NULL DEFAULT false,
  pause_social_publishing boolean NOT NULL DEFAULT false,
  pause_paystack_checkouts boolean NOT NULL DEFAULT false,
  whatsapp_webhooks_enabled boolean NOT NULL DEFAULT true,
  meta_webhooks_enabled boolean NOT NULL DEFAULT true,
  tiktok_webhooks_enabled boolean NOT NULL DEFAULT true,
  default_platform_fee_percent numeric(5,2) NOT NULL DEFAULT 2.00 CHECK (default_platform_fee_percent >= 0),
  min_platform_fee_ngn integer NOT NULL DEFAULT 50 CHECK (min_platform_fee_ngn >= 0),
  max_platform_fee_ngn integer NOT NULL DEFAULT 5000 CHECK (max_platform_fee_ngn >= 0),
  custom_fee_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text DEFAULT ''
);
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_platform_settings_version ON public.platform_settings;
CREATE TRIGGER trg_platform_settings_version
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_fee_overrides (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  fee_percent numeric(5,2) NOT NULL CHECK (fee_percent >= 0 AND fee_percent <= 100),
  updated_by text DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_fee_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_fee_overrides FORCE ROW LEVEL SECURITY;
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
DROP TRIGGER IF EXISTS trg_platform_fee_overrides_version ON public.platform_fee_overrides;
CREATE TRIGGER trg_platform_fee_overrides_version
  BEFORE UPDATE ON public.platform_fee_overrides
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Append-only immutable credit ledger
CREATE TABLE IF NOT EXISTS public.credit_ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  delta integer NOT NULL,
  balance_after integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('admin_grant', 'admin_deduct', 'admin_reset', 'plan_upgrade', 'topup')),
  reason text NOT NULL DEFAULT '',
  actor_id text NOT NULL,
  actor_email text DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.credit_ledger ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON public.credit_ledger (user_id, created_at DESC);
ALTER TABLE public.credit_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS credit_ledger_owner_read ON public.credit_ledger;
CREATE POLICY credit_ledger_owner_read ON public.credit_ledger
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid())::text = user_id OR (SELECT public.selliboo_is_admin()));

CREATE TABLE IF NOT EXISTS public.merchant_appeals (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  merchant_name text NOT NULL DEFAULT '',
  merchant_email text NOT NULL DEFAULT '',
  suspension_reason text NOT NULL DEFAULT '',
  appeal_message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected')),
  resolution_notes text NOT NULL DEFAULT '',
  resolved_by text DEFAULT '',
  resolved_by_email text DEFAULT '',
  resolved_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.merchant_appeals ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS merchant_appeals_status_idx
  ON public.merchant_appeals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS merchant_appeals_user_idx
  ON public.merchant_appeals (user_id, created_at DESC);
ALTER TABLE public.merchant_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_appeals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS merchant_appeals_owner_read ON public.merchant_appeals;
CREATE POLICY merchant_appeals_owner_read ON public.merchant_appeals
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid())::text = user_id OR (SELECT public.selliboo_is_admin()));
DROP POLICY IF EXISTS merchant_appeals_owner_insert ON public.merchant_appeals;
CREATE POLICY merchant_appeals_owner_insert ON public.merchant_appeals
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid())::text = user_id);
DROP POLICY IF EXISTS merchant_appeals_admin_update ON public.merchant_appeals;
CREATE POLICY merchant_appeals_admin_update ON public.merchant_appeals
  FOR UPDATE TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_merchant_appeals_version ON public.merchant_appeals;
CREATE TRIGGER trg_merchant_appeals_version
  BEFORE UPDATE ON public.merchant_appeals
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_broadcasts (
  id text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  target_plan text NOT NULL DEFAULT 'all',
  target_status text NOT NULL DEFAULT 'all',
  target_user_id text,
  dismissible boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_by_email text DEFAULT '',
  dismissed_by jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_broadcasts ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS platform_broadcasts_active_idx
  ON public.platform_broadcasts (active, created_at DESC);
ALTER TABLE public.platform_broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_broadcasts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_broadcasts_read ON public.platform_broadcasts;
CREATE POLICY platform_broadcasts_read ON public.platform_broadcasts
  FOR SELECT TO authenticated
  USING (
    (SELECT public.selliboo_is_admin())
    OR (active = true AND (target_user_id IS NULL OR target_user_id = (SELECT auth.uid())::text))
  );
DROP POLICY IF EXISTS platform_broadcasts_admin_write ON public.platform_broadcasts;
CREATE POLICY platform_broadcasts_admin_write ON public.platform_broadcasts
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_platform_broadcasts_version ON public.platform_broadcasts;
CREATE TRIGGER trg_platform_broadcasts_version
  BEFORE UPDATE ON public.platform_broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.platform_broadcast_dismissals (
  broadcast_id text NOT NULL REFERENCES public.platform_broadcasts(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (broadcast_id, user_id)
);
ALTER TABLE public.platform_broadcast_dismissals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_broadcast_dismissals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_broadcast_dismissals_owner ON public.platform_broadcast_dismissals;
CREATE POLICY platform_broadcast_dismissals_owner ON public.platform_broadcast_dismissals
  FOR ALL TO authenticated
  USING ((SELECT auth.uid())::text = user_id OR (SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT auth.uid())::text = user_id OR (SELECT public.selliboo_is_admin()));

CREATE TABLE IF NOT EXISTS public.webhook_events (
  id text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('paystack', 'whatsapp', 'meta', 'tiktok')),
  event_type text NOT NULL,
  tenant_user_id text,
  tenant_slug text,
  status text NOT NULL CHECK (status IN ('ok', 'failed', 'skipped')),
  http_status integer NOT NULL DEFAULT 200,
  payload_summary text NOT NULL DEFAULT '',
  raw_payload text NOT NULL DEFAULT '',
  error_message text DEFAULT '',
  replay_count integer NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  last_replayed_at timestamptz,
  signature_verified boolean NOT NULL DEFAULT true,
  receipt_id text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS signature_verified boolean NOT NULL DEFAULT true;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS receipt_id text;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS webhook_events_created_idx ON public.webhook_events (created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_events_tenant_idx
  ON public.webhook_events (tenant_user_id, created_at DESC)
  WHERE tenant_user_id IS NOT NULL;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_events_admin_read ON public.webhook_events;
CREATE POLICY webhook_events_admin_read ON public.webhook_events
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_webhook_events_version ON public.webhook_events;
CREATE TRIGGER trg_webhook_events_version
  BEFORE UPDATE ON public.webhook_events
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- Server-only hashed impersonation sessions: completely denied to browser clients
CREATE TABLE IF NOT EXISTS public.impersonation_sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  admin_id text NOT NULL,
  admin_email text NOT NULL DEFAULT '',
  target_user_id text NOT NULL,
  target_email text NOT NULL DEFAULT '',
  target_business_name text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.impersonation_sessions ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.impersonation_sessions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS impersonation_sessions_admin_idx
  ON public.impersonation_sessions (admin_id, expires_at DESC);
ALTER TABLE public.impersonation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.impersonation_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS impersonation_sessions_deny_client ON public.impersonation_sessions;
CREATE POLICY impersonation_sessions_deny_client ON public.impersonation_sessions
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_impersonation_sessions_version ON public.impersonation_sessions;
CREATE TRIGGER trg_impersonation_sessions_version
  BEFORE UPDATE ON public.impersonation_sessions
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.storefront_governance (
  slug text PRIMARY KEY,
  user_id text NOT NULL,
  frozen boolean NOT NULL DEFAULT false,
  freeze_reason text NOT NULL DEFAULT '',
  trust_approved boolean,
  custom_domain_status text NOT NULL DEFAULT 'unconfigured'
    CHECK (custom_domain_status IN ('unconfigured', 'pending_dns', 'verified', 'rejected')),
  custom_domain_note text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text DEFAULT ''
);
ALTER TABLE public.storefront_governance ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS storefront_governance_user_idx ON public.storefront_governance (user_id);
ALTER TABLE public.storefront_governance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_governance FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS storefront_governance_read ON public.storefront_governance;
CREATE POLICY storefront_governance_read ON public.storefront_governance
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid())::text = user_id OR (SELECT public.selliboo_is_admin()));
DROP POLICY IF EXISTS storefront_governance_admin_write ON public.storefront_governance;
CREATE POLICY storefront_governance_admin_write ON public.storefront_governance
  FOR ALL TO authenticated
  USING ((SELECT public.selliboo_is_admin()))
  WITH CHECK ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_storefront_governance_version ON public.storefront_governance;
CREATE TRIGGER trg_storefront_governance_version
  BEFORE UPDATE ON public.storefront_governance
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

ALTER TABLE IF EXISTS public.admin_audit_log
  ADD COLUMN IF NOT EXISTS before_state jsonb,
  ADD COLUMN IF NOT EXISTS after_state jsonb,
  ADD COLUMN IF NOT EXISTS impersonated_user_id text,
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS ip_address text DEFAULT '',
  ADD COLUMN IF NOT EXISTS admin_email text DEFAULT '';

-- ============================================================================
-- 4. Durable Webhook Inbox, Processing Queue, Deduplication, Leases,
--    Retry Attempts, Dead-Letter Vault & Operational Telemetry (7 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.webhook_inbox_receipts (
  id text PRIMARY KEY,
  endpoint text NOT NULL CHECK (endpoint IN ('meta', 'instagram', 'whatsapp', 'paystack', 'tiktok')),
  provider text NOT NULL DEFAULT 'meta',
  app_id text NOT NULL DEFAULT '',
  tenant_user_id text NOT NULL DEFAULT '',
  tenant_slug text NOT NULL DEFAULT '',
  raw_payload_sha256 text NOT NULL,
  signature_verified boolean NOT NULL DEFAULT true,
  verified_secret_source text NOT NULL DEFAULT 'app_env',
  items_received integer NOT NULL DEFAULT 0 CHECK (items_received >= 0),
  items_enqueued integer NOT NULL DEFAULT 0 CHECK (items_enqueued >= 0),
  items_duplicated integer NOT NULL DEFAULT 0 CHECK (items_duplicated >= 0),
  items_ignored integer NOT NULL DEFAULT 0 CHECK (items_ignored >= 0),
  worker_id text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_inbox_receipts_endpoint_idx
  ON public.webhook_inbox_receipts (endpoint, received_at DESC);
CREATE INDEX IF NOT EXISTS webhook_inbox_receipts_tenant_idx
  ON public.webhook_inbox_receipts (tenant_user_id, received_at DESC);
ALTER TABLE public.webhook_inbox_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_inbox_receipts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_inbox_receipts_deny_client ON public.webhook_inbox_receipts;
CREATE POLICY webhook_inbox_receipts_deny_client ON public.webhook_inbox_receipts
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_inbox_receipts_version ON public.webhook_inbox_receipts;
CREATE TRIGGER trg_webhook_inbox_receipts_version
  BEFORE UPDATE ON public.webhook_inbox_receipts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_queue_jobs (
  id text PRIMARY KEY,
  sequence_no bigserial NOT NULL,
  receipt_id text REFERENCES public.webhook_inbox_receipts(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'facebook_page',
  endpoint text NOT NULL CHECK (endpoint IN ('meta', 'instagram', 'whatsapp', 'paystack', 'tiktok')),
  app_id text NOT NULL DEFAULT '',
  asset_id text NOT NULL DEFAULT '',
  tenant_user_id text NOT NULL,
  tenant_slug text NOT NULL DEFAULT '',
  event_kind text NOT NULL DEFAULT 'event',
  field text NOT NULL DEFAULT '',
  conversation_key text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL,
  signature_verified boolean NOT NULL DEFAULT true,
  verified_secret_source text NOT NULL DEFAULT 'app_env',
  raw_payload_sha256 text NOT NULL DEFAULT '',
  encrypted_payload text,
  payload_summary text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'retry_scheduled', 'completed', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1 AND max_attempts <= 50),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  lease_token text,
  processing_started_at timestamptz,
  locked_until timestamptz,
  completed_at timestamptz,
  dead_lettered_at timestamptz,
  latency_ms integer,
  last_error text,
  replay_count integer NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  last_replayed_at timestamptz,
  last_replayed_by text,
  raw_expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  raw_purged_at timestamptz,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (endpoint, idempotency_key)
);
ALTER TABLE public.webhook_queue_jobs
  ADD COLUMN IF NOT EXISTS receipt_id text REFERENCES public.webhook_inbox_receipts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'facebook_page',
  ADD COLUMN IF NOT EXISTS app_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tenant_slug text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS event_kind text NOT NULL DEFAULT 'event',
  ADD COLUMN IF NOT EXISTS field text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS signature_verified boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS verified_secret_source text NOT NULL DEFAULT 'app_env',
  ADD COLUMN IF NOT EXISTS raw_payload_sha256 text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS encrypted_payload text,
  ADD COLUMN IF NOT EXISTS payload_summary text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lease_token text,
  ADD COLUMN IF NOT EXISTS processing_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS dead_lettered_at timestamptz,
  ADD COLUMN IF NOT EXISTS latency_ms integer,
  ADD COLUMN IF NOT EXISTS replay_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_replayed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_replayed_by text,
  ADD COLUMN IF NOT EXISTS raw_expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  ADD COLUMN IF NOT EXISTS raw_purged_at timestamptz,
  ADD COLUMN IF NOT EXISTS asset_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS conversation_key text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS locked_by text,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.webhook_queue_jobs
  DROP CONSTRAINT IF EXISTS webhook_queue_jobs_endpoint_check;
ALTER TABLE public.webhook_queue_jobs
  ADD CONSTRAINT webhook_queue_jobs_endpoint_check
    CHECK (endpoint IN ('meta', 'instagram', 'whatsapp', 'paystack', 'tiktok'));
ALTER TABLE public.webhook_queue_jobs
  DROP CONSTRAINT IF EXISTS webhook_queue_jobs_status_check;
ALTER TABLE public.webhook_queue_jobs
  ADD CONSTRAINT webhook_queue_jobs_status_check
    CHECK (status IN ('pending', 'processing', 'retry_scheduled', 'completed', 'dead_letter'));
CREATE INDEX IF NOT EXISTS webhook_queue_jobs_claim_idx
  ON public.webhook_queue_jobs (status, next_attempt_at ASC, sequence_no ASC);
CREATE INDEX IF NOT EXISTS webhook_queue_jobs_lease_idx
  ON public.webhook_queue_jobs (locked_until ASC) WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS webhook_queue_jobs_conv_active_idx
  ON public.webhook_queue_jobs (conversation_key, locked_until) WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS webhook_queue_jobs_tenant_idx
  ON public.webhook_queue_jobs (tenant_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_queue_jobs_raw_exp_idx
  ON public.webhook_queue_jobs (raw_expires_at ASC) WHERE encrypted_payload IS NOT NULL;
ALTER TABLE public.webhook_queue_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_queue_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_queue_jobs_deny_client ON public.webhook_queue_jobs;
CREATE POLICY webhook_queue_jobs_deny_client ON public.webhook_queue_jobs
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_queue_jobs_version ON public.webhook_queue_jobs;
CREATE TRIGGER trg_webhook_queue_jobs_version
  BEFORE UPDATE ON public.webhook_queue_jobs
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_idempotency_keys (
  endpoint text NOT NULL,
  idempotency_key text NOT NULL,
  tenant_user_id text NOT NULL,
  job_id text REFERENCES public.webhook_queue_jobs(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (endpoint, idempotency_key)
);
ALTER TABLE public.webhook_idempotency_keys
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS webhook_idempotency_keys_exp_idx
  ON public.webhook_idempotency_keys (expires_at ASC);
CREATE INDEX IF NOT EXISTS webhook_idempotency_keys_tenant_idx
  ON public.webhook_idempotency_keys (tenant_user_id);
ALTER TABLE public.webhook_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_idempotency_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_idempotency_keys_deny_client ON public.webhook_idempotency_keys;
CREATE POLICY webhook_idempotency_keys_deny_client ON public.webhook_idempotency_keys
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_idempotency_keys_version ON public.webhook_idempotency_keys;
CREATE TRIGGER trg_webhook_idempotency_keys_version
  BEFORE UPDATE ON public.webhook_idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_job_attempts (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES public.webhook_queue_jobs(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  worker_id text NOT NULL DEFAULT '',
  lease_token text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'completed', 'retry_scheduled', 'dead_letter', 'lease_expired')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  latency_ms integer,
  next_attempt_at timestamptz,
  error_message text,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS webhook_job_attempts_job_idx
  ON public.webhook_job_attempts (job_id, attempt_number DESC);
ALTER TABLE public.webhook_job_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_job_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_job_attempts_deny_client ON public.webhook_job_attempts;
CREATE POLICY webhook_job_attempts_deny_client ON public.webhook_job_attempts
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_job_attempts_version ON public.webhook_job_attempts;
CREATE TRIGGER trg_webhook_job_attempts_version
  BEFORE UPDATE ON public.webhook_job_attempts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_dead_letters (
  id text PRIMARY KEY,
  job_id text NOT NULL UNIQUE REFERENCES public.webhook_queue_jobs(id) ON DELETE CASCADE,
  receipt_id text,
  endpoint text NOT NULL CHECK (endpoint IN ('meta', 'instagram', 'whatsapp', 'paystack', 'tiktok')),
  provider text NOT NULL DEFAULT 'facebook_page',
  tenant_user_id text NOT NULL,
  tenant_slug text NOT NULL DEFAULT '',
  asset_id text NOT NULL DEFAULT '',
  event_kind text NOT NULL DEFAULT 'event',
  idempotency_key text NOT NULL,
  conversation_key text NOT NULL DEFAULT '',
  attempts integer NOT NULL DEFAULT 1,
  max_attempts integer NOT NULL DEFAULT 5,
  last_error text NOT NULL DEFAULT '',
  payload_summary text NOT NULL DEFAULT '',
  encrypted_payload text,
  raw_expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  raw_purged_at timestamptz,
  dead_lettered_at timestamptz NOT NULL DEFAULT now(),
  replayed_at timestamptz,
  replayed_by text,
  replay_count integer NOT NULL DEFAULT 0,
  resolved_at timestamptz,
  resolution_note text,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_dead_letters_open_idx
  ON public.webhook_dead_letters (dead_lettered_at DESC) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS webhook_dead_letters_tenant_idx
  ON public.webhook_dead_letters (tenant_user_id, dead_lettered_at DESC);
ALTER TABLE public.webhook_dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_dead_letters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_dead_letters_deny_client ON public.webhook_dead_letters;
CREATE POLICY webhook_dead_letters_deny_client ON public.webhook_dead_letters
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_dead_letters_version ON public.webhook_dead_letters;
CREATE TRIGGER trg_webhook_dead_letters_version
  BEFORE UPDATE ON public.webhook_dead_letters
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_reliability_counters (
  scope text PRIMARY KEY DEFAULT 'global',
  received_total bigint NOT NULL DEFAULT 0,
  verified_total bigint NOT NULL DEFAULT 0,
  enqueued_total bigint NOT NULL DEFAULT 0,
  completed_total bigint NOT NULL DEFAULT 0,
  duplicate_total bigint NOT NULL DEFAULT 0,
  retry_total bigint NOT NULL DEFAULT 0,
  dlq_moved_total bigint NOT NULL DEFAULT 0,
  replayed_total bigint NOT NULL DEFAULT 0,
  crash_recovered_total bigint NOT NULL DEFAULT 0,
  unauthorized_ignored_total bigint NOT NULL DEFAULT 0,
  purged_payloads_total bigint NOT NULL DEFAULT 0,
  last_purge_at timestamptz,
  rejects_by_reason jsonb NOT NULL DEFAULT '{}'::jsonb,
  latency_samples_ms jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.webhook_reliability_counters (scope)
VALUES ('global')
ON CONFLICT (scope) DO NOTHING;
ALTER TABLE public.webhook_reliability_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_reliability_counters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_reliability_counters_deny_client ON public.webhook_reliability_counters;
CREATE POLICY webhook_reliability_counters_deny_client ON public.webhook_reliability_counters
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);
DROP TRIGGER IF EXISTS trg_webhook_reliability_counters_version ON public.webhook_reliability_counters;
CREATE TRIGGER trg_webhook_reliability_counters_version
  BEFORE UPDATE ON public.webhook_reliability_counters
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE TABLE IF NOT EXISTS public.webhook_reliability_alerts (
  id text PRIMARY KEY,
  code text NOT NULL,
  endpoint text,
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('warning', 'critical')),
  message text NOT NULL DEFAULT '',
  occurrence_count integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.webhook_reliability_alerts
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS webhook_reliability_alerts_open_idx
  ON public.webhook_reliability_alerts (code, endpoint) WHERE resolved_at IS NULL;
ALTER TABLE public.webhook_reliability_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_reliability_alerts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_reliability_alerts_admin ON public.webhook_reliability_alerts;
CREATE POLICY webhook_reliability_alerts_admin ON public.webhook_reliability_alerts
  FOR SELECT TO authenticated
  USING ((SELECT public.selliboo_is_admin()));
DROP TRIGGER IF EXISTS trg_webhook_reliability_alerts_version ON public.webhook_reliability_alerts;
CREATE TRIGGER trg_webhook_reliability_alerts_version
  BEFORE UPDATE ON public.webhook_reliability_alerts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

-- ============================================================================
-- 5. Transactional Multi-Table PostgreSQL RPC Functions (service_role only)
-- ============================================================================

-- Atomic storefront checkout commit: pending order + payment tx + inquiry + coupon + analytics + abandoned bag recovery
CREATE OR REPLACE FUNCTION public.selliboo_tx_record_checkout_bundle(
  p_user_id uuid,
  p_pending_order jsonb,
  p_payment_tx jsonb,
  p_inquiry jsonb,
  p_storefront_slug text DEFAULT NULL,
  p_coupon_code text DEFAULT NULL,
  p_day_key date DEFAULT current_date,
  p_revenue bigint DEFAULT 0,
  p_phone_tail text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
  v_order_id text := p_pending_order->>'id';
  v_order_num integer := COALESCE((p_pending_order->>'orderNumber')::integer, 0);
  v_pay_ref text := NULLIF(trim(COALESCE(p_pending_order->>'paymentReference', '')), '');
  v_tx_id text := COALESCE(NULLIF(p_payment_tx->>'id', ''), v_order_id);
  v_inq_id text := p_inquiry->>'id';
BEGIN
  INSERT INTO public.storefront_pending_orders (
    id, user_id, storefront_slug, order_number, payment_reference,
    customer_name, customer_phone, customer_email, total,
    payment_method, payment_status, status, acked, payload, created_at, updated_at
  ) VALUES (
    v_order_id,
    p_user_id,
    NULLIF(lower(trim(COALESCE(p_storefront_slug, ''))), ''),
    v_order_num,
    v_pay_ref,
    COALESCE(p_pending_order->>'customerName', ''),
    COALESCE(p_pending_order->>'customerPhone', ''),
    COALESCE(p_pending_order->>'customerEmail', ''),
    GREATEST(0, COALESCE((p_pending_order->>'total')::integer, 0)),
    COALESCE(p_pending_order->>'paymentMethod', 'transfer'),
    COALESCE(p_pending_order->>'paymentStatus', 'pending'),
    COALESCE(p_pending_order->>'status', 'awaiting'),
    false,
    p_pending_order,
    v_now,
    v_now
  )
  ON CONFLICT (id) DO UPDATE SET
    payment_status = EXCLUDED.payment_status,
    status = EXCLUDED.status,
    payload = EXCLUDED.payload,
    updated_at = v_now;

  INSERT INTO public.tenant_payment_transactions (
    id, user_id, tx_key, reference, order_number,
    customer_name, customer_phone, provider, status, settlement_status,
    amount_gross, platform_fee, merchant_net, currency, document_key, payload, created_at, updated_at
  ) VALUES (
    p_user_id::text || ':' || v_tx_id,
    p_user_id,
    v_tx_id,
    NULLIF(trim(COALESCE(p_payment_tx->>'reference', '')), ''),
    NULLIF(COALESCE(p_payment_tx->>'orderNumber', ''), '')::integer,
    COALESCE(p_payment_tx->>'customerName', ''),
    COALESCE(p_payment_tx->>'customerPhone', ''),
    COALESCE(p_payment_tx->>'provider', 'paystack'),
    COALESCE(p_payment_tx->>'status', 'pending'),
    COALESCE(p_payment_tx->>'settlementStatus', 'pending'),
    COALESCE((p_payment_tx->>'amount')::integer, 0),
    COALESCE((p_payment_tx->>'platformFee')::integer, 0),
    COALESCE((p_payment_tx->>'merchantNet')::integer, 0),
    COALESCE(p_payment_tx->>'currency', 'NGN'),
    NULLIF(COALESCE(p_payment_tx->>'documentKey', ''), ''),
    p_payment_tx,
    v_now,
    v_now
  )
  ON CONFLICT (user_id, tx_key) DO UPDATE SET
    status = EXCLUDED.status,
    settlement_status = EXCLUDED.settlement_status,
    payload = EXCLUDED.payload,
    updated_at = v_now;

  IF v_inq_id IS NOT NULL AND v_inq_id <> '' THEN
    INSERT INTO public.storefront_pending_inquiries (
      id, user_id, storefront_slug, channel, customer_name, customer_phone, message, acked, payload, created_at, updated_at
    ) VALUES (
      v_inq_id,
      p_user_id,
      NULLIF(lower(trim(COALESCE(p_storefront_slug, ''))), ''),
      COALESCE(p_inquiry->>'channel', 'Storefront'),
      COALESCE(p_inquiry->>'customerName', ''),
      COALESCE(p_inquiry->>'customerPhone', ''),
      COALESCE(p_inquiry->>'message', ''),
      false,
      p_inquiry,
      v_now,
      v_now
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  IF p_storefront_slug IS NOT NULL AND p_coupon_code IS NOT NULL AND trim(p_coupon_code) <> '' THEN
    UPDATE public.storefront_coupons
    SET used_count = used_count + 1, updated_at = v_now
    WHERE storefront_slug = lower(trim(p_storefront_slug))
      AND upper(trim(code)) = upper(trim(p_coupon_code));
  END IF;

  INSERT INTO public.storefront_analytics_totals (user_id, purchases, revenue, updated_at)
  VALUES (p_user_id, 1, GREATEST(0, p_revenue), v_now)
  ON CONFLICT (user_id) DO UPDATE SET
    purchases = public.storefront_analytics_totals.purchases + 1,
    revenue = public.storefront_analytics_totals.revenue + GREATEST(0, p_revenue),
    updated_at = v_now;

  INSERT INTO public.storefront_analytics_daily (id, user_id, day_key, purchases, revenue, updated_at)
  VALUES (p_user_id::text || ':' || p_day_key::text, p_user_id, p_day_key, 1, GREATEST(0, p_revenue), v_now)
  ON CONFLICT (user_id, day_key) DO UPDATE SET
    purchases = public.storefront_analytics_daily.purchases + 1,
    revenue = public.storefront_analytics_daily.revenue + GREATEST(0, p_revenue),
    updated_at = v_now;

  IF length(COALESCE(p_phone_tail, '')) >= 10 THEN
    UPDATE public.storefront_abandoned_bags
    SET status = 'recovered', updated_at = v_now
    WHERE user_id = p_user_id AND status = 'open' AND phone_tail = p_phone_tail;
  END IF;

  RETURN jsonb_build_object('ok', true, 'orderId', v_order_id, 'txId', v_tx_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_record_checkout_bundle(uuid, jsonb, jsonb, jsonb, text, text, date, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_record_checkout_bundle(uuid, jsonb, jsonb, jsonb, text, text, date, bigint, text) TO service_role;

-- Atomic storefront analytics event increment (eliminates lost-counter races)
CREATE OR REPLACE FUNCTION public.selliboo_tx_increment_analytics(
  p_user_id uuid,
  p_event text,
  p_day_key date DEFAULT current_date,
  p_product_id text DEFAULT NULL,
  p_revenue bigint DEFAULT 0
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sv bigint := CASE WHEN p_event = 'store_view' THEN 1 ELSE 0 END;
  v_pv bigint := CASE WHEN p_event = 'product_view' THEN 1 ELSE 0 END;
  v_ab bigint := CASE WHEN p_event = 'add_to_bag' THEN 1 ELSE 0 END;
  v_cs bigint := CASE WHEN p_event = 'checkout_start' THEN 1 ELSE 0 END;
  v_pu bigint := CASE WHEN p_event = 'purchase' THEN 1 ELSE 0 END;
  v_rev bigint := CASE WHEN p_event = 'purchase' THEN GREATEST(0, p_revenue) ELSE 0 END;
  v_now timestamptz := now();
BEGIN
  INSERT INTO public.storefront_analytics_totals (
    user_id, store_views, product_views, add_to_bags, checkout_starts, purchases, revenue,
    product_view_counts, updated_at
  ) VALUES (
    p_user_id, v_sv, v_pv, v_ab, v_cs, v_pu, v_rev,
    CASE WHEN p_event = 'product_view' AND p_product_id IS NOT NULL AND p_product_id <> ''
      THEN jsonb_build_object(p_product_id, 1) ELSE '{}'::jsonb END,
    v_now
  )
  ON CONFLICT (user_id) DO UPDATE SET
    store_views = public.storefront_analytics_totals.store_views + v_sv,
    product_views = public.storefront_analytics_totals.product_views + v_pv,
    add_to_bags = public.storefront_analytics_totals.add_to_bags + v_ab,
    checkout_starts = public.storefront_analytics_totals.checkout_starts + v_cs,
    purchases = public.storefront_analytics_totals.purchases + v_pu,
    revenue = public.storefront_analytics_totals.revenue + v_rev,
    product_view_counts = CASE
      WHEN p_event = 'product_view' AND p_product_id IS NOT NULL AND p_product_id <> '' THEN
        jsonb_set(
          public.storefront_analytics_totals.product_view_counts,
          ARRAY[p_product_id],
          to_jsonb(COALESCE((public.storefront_analytics_totals.product_view_counts->>p_product_id)::bigint, 0) + 1),
          true
        )
      ELSE public.storefront_analytics_totals.product_view_counts
    END,
    updated_at = v_now;

  INSERT INTO public.storefront_analytics_daily (
    id, user_id, day_key, store_views, product_views, add_to_bags, checkout_starts, purchases, revenue, updated_at
  ) VALUES (
    p_user_id::text || ':' || p_day_key::text, p_user_id, p_day_key, v_sv, v_pv, v_ab, v_cs, v_pu, v_rev, v_now
  )
  ON CONFLICT (user_id, day_key) DO UPDATE SET
    store_views = public.storefront_analytics_daily.store_views + v_sv,
    product_views = public.storefront_analytics_daily.product_views + v_pv,
    add_to_bags = public.storefront_analytics_daily.add_to_bags + v_ab,
    checkout_starts = public.storefront_analytics_daily.checkout_starts + v_cs,
    purchases = public.storefront_analytics_daily.purchases + v_pu,
    revenue = public.storefront_analytics_daily.revenue + v_rev,
    updated_at = v_now;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_increment_analytics(uuid, text, date, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_increment_analytics(uuid, text, date, text, bigint) TO service_role;

-- Atomic credit balance adjustment + append-only ledger entry with row lock
CREATE OR REPLACE FUNCTION public.selliboo_tx_adjust_credit_ledger(
  p_user_id uuid,
  p_entry_id text,
  p_delta integer,
  p_kind text,
  p_reason text,
  p_actor_id text,
  p_actor_email text DEFAULT '',
  p_reset_to integer DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur integer;
  v_next integer;
BEGIN
  INSERT INTO public.tenant_settings (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT credits_balance INTO v_cur FROM public.tenant_settings WHERE user_id = p_user_id FOR UPDATE;
  IF p_reset_to IS NOT NULL THEN
    v_next := GREATEST(0, p_reset_to);
  ELSE
    v_next := GREATEST(0, COALESCE(v_cur, 0) + p_delta);
  END IF;
  UPDATE public.tenant_settings SET credits_balance = v_next, updated_at = now() WHERE user_id = p_user_id;
  INSERT INTO public.credit_ledger (id, user_id, delta, balance_after, kind, reason, actor_id, actor_email, created_at)
  VALUES (p_entry_id, p_user_id::text, p_delta, v_next, p_kind, COALESCE(p_reason, ''), p_actor_id, COALESCE(p_actor_email, ''), now());
  RETURN v_next;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_adjust_credit_ledger(uuid, text, integer, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_adjust_credit_ledger(uuid, text, integer, text, text, text, text, integer) TO service_role;

-- Atomic Meta Ad Campaign hierarchy creation (Campaign + Ad Set + Ad + immutable Audit Log)
CREATE OR REPLACE FUNCTION public.selliboo_tx_create_ad_hierarchy(
  p_user_id uuid,
  p_campaign jsonb,
  p_ad_set jsonb,
  p_ad jsonb,
  p_audit jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  INSERT INTO public.meta_ad_campaigns (
    id, user_id, ad_account_id, page_id, meta_campaign_id, name, objective,
    special_ad_categories, daily_budget_minor, currency, status,
    spend_minor, impressions, clicks, created_at, updated_at
  ) VALUES (
    p_campaign->>'id', p_user_id, p_campaign->>'ad_account_id', p_campaign->>'page_id',
    NULLIF(p_campaign->>'meta_campaign_id', ''), p_campaign->>'name', p_campaign->>'objective',
    COALESCE(p_campaign->'special_ad_categories', '[]'::jsonb),
    COALESCE((p_campaign->>'daily_budget_minor')::bigint, 0),
    COALESCE(p_campaign->>'currency', 'NGN'),
    COALESCE(p_campaign->>'status', 'PAUSED'),
    0, 0, 0, v_now, v_now
  );

  INSERT INTO public.meta_ad_sets (
    id, user_id, campaign_id, ad_account_id, meta_ad_set_id, name,
    daily_budget_minor, optimization_goal, billing_event, targeting_summary,
    status, created_at, updated_at
  ) VALUES (
    p_ad_set->>'id', p_user_id, p_ad_set->>'campaign_id', p_ad_set->>'ad_account_id',
    NULLIF(p_ad_set->>'meta_ad_set_id', ''), p_ad_set->>'name',
    COALESCE((p_ad_set->>'daily_budget_minor')::bigint, 0),
    COALESCE(p_ad_set->>'optimization_goal', 'CONVERSATIONS'),
    COALESCE(p_ad_set->>'billing_event', 'IMPRESSIONS'),
    COALESCE(p_ad_set->>'targeting_summary', ''),
    COALESCE(p_ad_set->>'status', 'PAUSED'),
    v_now, v_now
  );

  INSERT INTO public.meta_ads (
    id, user_id, ad_set_id, campaign_id, ad_account_id, page_id,
    instagram_actor_id, meta_ad_id, name, headline, primary_text,
    destination_url, media_url, partnership_content_id, status, created_at, updated_at
  ) VALUES (
    p_ad->>'id', p_user_id, p_ad->>'ad_set_id', p_ad->>'campaign_id',
    p_ad->>'ad_account_id', p_ad->>'page_id',
    NULLIF(p_ad->>'instagram_actor_id', ''), NULLIF(p_ad->>'meta_ad_id', ''),
    p_ad->>'name', COALESCE(p_ad->>'headline', ''), COALESCE(p_ad->>'primary_text', ''),
    COALESCE(p_ad->>'destination_url', ''), NULLIF(p_ad->>'media_url', ''),
    NULLIF(p_ad->>'partnership_content_id', ''), COALESCE(p_ad->>'status', 'PAUSED'),
    v_now, v_now
  );

  INSERT INTO public.meta_ad_actions (
    id, user_id, actor_id, actor_email, ad_account_id, entity_type, entity_id,
    action, before_state, after_state, confirmed_spend_modal, created_at
  ) VALUES (
    p_audit->>'id', p_user_id, p_audit->>'actor_id', COALESCE(p_audit->>'actor_email', ''),
    p_audit->>'ad_account_id', p_audit->>'entity_type', p_audit->>'entity_id',
    p_audit->>'action', COALESCE(p_audit->'before_state', '{}'::jsonb),
    COALESCE(p_audit->'after_state', '{}'::jsonb),
    COALESCE((p_audit->>'confirmed_spend_modal')::boolean, false), v_now
  );

  RETURN jsonb_build_object('ok', true, 'campaignId', p_campaign->>'id');
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_create_ad_hierarchy(uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_create_ad_hierarchy(uuid, jsonb, jsonb, jsonb, jsonb) TO service_role;

-- Atomic full tenant GDPR / Meta data deletion purge across all operational tables
CREATE OR REPLACE FUNCTION public.selliboo_tx_delete_tenant_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.storefront_coupons WHERE user_id = p_user_id;
  DELETE FROM public.storefront_pending_orders WHERE user_id = p_user_id;
  DELETE FROM public.storefront_pending_inquiries WHERE user_id = p_user_id;
  DELETE FROM public.storefront_abandoned_bags WHERE user_id = p_user_id;
  DELETE FROM public.storefront_analytics_daily WHERE user_id = p_user_id;
  DELETE FROM public.storefront_analytics_totals WHERE user_id = p_user_id;
  DELETE FROM public.tenant_media_assets WHERE user_id = p_user_id;
  DELETE FROM public.tenant_channel_configs WHERE user_id = p_user_id;
  DELETE FROM public.tenant_external_contacts WHERE user_id = p_user_id;
  DELETE FROM public.tenant_settings WHERE user_id = p_user_id;
  DELETE FROM public.tenant_order_records WHERE user_id = p_user_id;
  DELETE FROM public.tenant_payment_transactions WHERE user_id = p_user_id;
  DELETE FROM public.tenant_customer_profiles WHERE user_id = p_user_id;
  DELETE FROM public.tenant_followup_rules WHERE user_id = p_user_id;
  DELETE FROM public.tenant_followup_drafts WHERE user_id = p_user_id;
  DELETE FROM public.tenant_followup_policies WHERE user_id = p_user_id;
  DELETE FROM public.tenant_catalog_products WHERE user_id = p_user_id;
  DELETE FROM public.tenant_catalog_meta WHERE user_id = p_user_id;
  DELETE FROM public.tenant_inbox_threads WHERE user_id = p_user_id;
  DELETE FROM public.tenant_inbox_quick_replies WHERE user_id = p_user_id;
  DELETE FROM public.tenant_inbox_staff WHERE user_id = p_user_id;
  DELETE FROM public.merchant_mfa_recovery_codes WHERE user_id = p_user_id;
  DELETE FROM public.merchant_security_notifications WHERE user_id = p_user_id;
  DELETE FROM public.tenant_inbox_suggested_replies WHERE user_id = p_user_id;
  DELETE FROM public.tenant_social_leads WHERE user_id = p_user_id;
  DELETE FROM public.tenant_social_leads_meta WHERE user_id = p_user_id;
  DELETE FROM public.tenant_social_content_posts WHERE user_id = p_user_id;
  DELETE FROM public.tenant_social_content_meta WHERE user_id = p_user_id;
  DELETE FROM public.tenant_insights_snapshots WHERE user_id = p_user_id;
  DELETE FROM public.tenant_storefronts WHERE user_id = p_user_id;
  DELETE FROM public.tenant_workspaces WHERE user_id = p_user_id;
  DELETE FROM public.meta_token_vault WHERE user_id = p_user_id;
  DELETE FROM public.meta_discovery_sessions WHERE user_id = p_user_id;
  DELETE FROM public.meta_grants WHERE user_id = p_user_id;
  DELETE FROM public.meta_subscription_state WHERE user_id = p_user_id;
  DELETE FROM public.meta_webhook_alerts WHERE user_id = p_user_id;
  DELETE FROM public.meta_linked_identity WHERE user_id = p_user_id;
  DELETE FROM public.meta_contact_identities WHERE user_id = p_user_id;
  DELETE FROM public.meta_human_agent_replies WHERE user_id = p_user_id;
  DELETE FROM public.meta_scheduled_posts WHERE user_id = p_user_id;
  DELETE FROM public.meta_page_mentions WHERE user_id = p_user_id;
  DELETE FROM public.meta_paid_leads WHERE user_id = p_user_id;
  DELETE FROM public.meta_lead_forms WHERE user_id = p_user_id;
  DELETE FROM public.meta_utility_templates WHERE user_id = p_user_id;
  DELETE FROM public.meta_notification_rules WHERE user_id = p_user_id;
  DELETE FROM public.meta_consent_records WHERE user_id = p_user_id;
  DELETE FROM public.meta_insight_snapshots WHERE user_id = p_user_id;
  DELETE FROM public.meta_ads WHERE user_id = p_user_id;
  DELETE FROM public.meta_ad_sets WHERE user_id = p_user_id;
  DELETE FROM public.meta_ad_campaigns WHERE user_id = p_user_id;
  DELETE FROM public.meta_ad_accounts WHERE user_id = p_user_id;
  DELETE FROM public.meta_partnership_grants WHERE user_id = p_user_id;
  DELETE FROM public.meta_conversion_outbox WHERE user_id = p_user_id;
  DELETE FROM public.meta_conversion_configs WHERE user_id = p_user_id;
  DELETE FROM public.meta_asset_registry WHERE user_id = p_user_id;
  DELETE FROM public.social_connections WHERE user_id = p_user_id;
  DELETE FROM public.webhook_dead_letters WHERE tenant_user_id = p_user_id::text;
  DELETE FROM public.webhook_queue_jobs WHERE tenant_user_id = p_user_id::text;
  DELETE FROM public.webhook_idempotency_keys WHERE tenant_user_id = p_user_id::text;
  DELETE FROM public.webhook_inbox_receipts WHERE tenant_user_id = p_user_id::text;
  RETURN jsonb_build_object('ok', true, 'userId', p_user_id::text);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_delete_tenant_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_delete_tenant_data(uuid) TO service_role;

-- Atomic durable webhook intake: receipt + DB-level deduplication + queue insert + telemetry counters
CREATE OR REPLACE FUNCTION public.selliboo_tx_enqueue_webhook_batch(
  p_receipt jsonb,
  p_items jsonb,
  p_idem_expires_at timestamptz,
  p_ignored_count integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
  v_receipt_id text := p_receipt->>'id';
  v_item jsonb;
  v_claimed_key text;
  v_enqueued jsonb := '[]'::jsonb;
  v_dup_keys jsonb := '[]'::jsonb;
  v_enqueued_count integer := 0;
  v_dup_count integer := 0;
  v_job public.webhook_queue_jobs%ROWTYPE;
BEGIN
  IF COALESCE((p_receipt->>'signature_verified')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Refusing to enqueue unverified webhook batch.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.webhook_inbox_receipts (
    id, endpoint, provider, app_id, tenant_user_id, tenant_slug,
    raw_payload_sha256, signature_verified, verified_secret_source,
    items_received, items_enqueued, items_duplicated, items_ignored,
    worker_id, received_at
  ) VALUES (
    v_receipt_id,
    COALESCE(NULLIF(p_receipt->>'endpoint', ''), 'meta'),
    COALESCE(NULLIF(p_receipt->>'provider', ''), 'facebook_page'),
    COALESCE(p_receipt->>'app_id', ''),
    COALESCE(p_receipt->>'tenant_user_id', ''),
    COALESCE(p_receipt->>'tenant_slug', ''),
    COALESCE(p_receipt->>'raw_payload_sha256', ''),
    true,
    COALESCE(NULLIF(p_receipt->>'verified_secret_source', ''), 'app_env'),
    COALESCE(jsonb_array_length(COALESCE(p_items, '[]'::jsonb)), 0),
    0,
    0,
    GREATEST(0, COALESCE(p_ignored_count, 0)),
    COALESCE(p_receipt->>'worker_id', ''),
    COALESCE((p_receipt->>'received_at')::timestamptz, v_now)
  );

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    v_claimed_key := NULL;
    INSERT INTO public.webhook_idempotency_keys (
      endpoint, idempotency_key, tenant_user_id, job_id, expires_at, created_at
    ) VALUES (
      v_item->>'endpoint',
      v_item->>'idempotency_key',
      v_item->>'tenant_user_id',
      NULL,
      p_idem_expires_at,
      v_now
    )
    ON CONFLICT (endpoint, idempotency_key) DO UPDATE
      SET tenant_user_id = EXCLUDED.tenant_user_id,
          job_id = NULL,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now
      WHERE public.webhook_idempotency_keys.expires_at <= v_now
    RETURNING idempotency_key INTO v_claimed_key;

    IF v_claimed_key IS NULL THEN
      v_dup_count := v_dup_count + 1;
      v_dup_keys := v_dup_keys || to_jsonb(v_item->>'idempotency_key');
      CONTINUE;
    END IF;

    -- Remove any previously expired job occupying the same (endpoint, idempotency_key)
    DELETE FROM public.webhook_queue_jobs
    WHERE endpoint = v_item->>'endpoint'
      AND idempotency_key = v_item->>'idempotency_key';

    INSERT INTO public.webhook_queue_jobs (
      id, receipt_id, provider, endpoint, app_id, asset_id,
      tenant_user_id, tenant_slug, event_kind, field,
      conversation_key, idempotency_key, signature_verified,
      verified_secret_source, raw_payload_sha256, encrypted_payload,
      payload_summary, status, attempts, max_attempts, next_attempt_at,
      replay_count, raw_expires_at, created_at
    ) VALUES (
      v_item->>'id',
      v_receipt_id,
      v_item->>'provider',
      v_item->>'endpoint',
      COALESCE(v_item->>'app_id', ''),
      COALESCE(v_item->>'asset_id', ''),
      v_item->>'tenant_user_id',
      COALESCE(v_item->>'tenant_slug', ''),
      COALESCE(v_item->>'event_kind', 'event'),
      COALESCE(v_item->>'field', ''),
      COALESCE(v_item->>'conversation_key', ''),
      v_item->>'idempotency_key',
      true,
      COALESCE(NULLIF(v_item->>'verified_secret_source', ''), 'app_env'),
      COALESCE(v_item->>'raw_payload_sha256', ''),
      v_item->>'encrypted_payload',
      COALESCE(v_item->>'payload_summary', ''),
      'pending',
      0,
      GREATEST(1, LEAST(20, COALESCE((v_item->>'max_attempts')::integer, 5))),
      COALESCE((v_item->>'next_attempt_at')::timestamptz, v_now),
      0,
      COALESCE((v_item->>'raw_expires_at')::timestamptz, v_now + interval '7 days'),
      COALESCE((v_item->>'received_at')::timestamptz, v_now)
    )
    RETURNING * INTO v_job;

    UPDATE public.webhook_idempotency_keys
    SET job_id = v_job.id
    WHERE endpoint = v_job.endpoint
      AND idempotency_key = v_job.idempotency_key;

    v_enqueued_count := v_enqueued_count + 1;
    v_enqueued := v_enqueued || jsonb_build_object(
      'id', v_job.id,
      'sequence_no', v_job.sequence_no,
      'idempotency_key', v_job.idempotency_key
    );
  END LOOP;

  UPDATE public.webhook_inbox_receipts
  SET items_enqueued = v_enqueued_count,
      items_duplicated = v_dup_count
  WHERE id = v_receipt_id;

  INSERT INTO public.webhook_reliability_counters (
    scope, received_total, verified_total, enqueued_total, duplicate_total, unauthorized_ignored_total
  ) VALUES (
    'global', 1, 1, v_enqueued_count, v_dup_count, GREATEST(0, COALESCE(p_ignored_count, 0))
  )
  ON CONFLICT (scope) DO UPDATE
    SET received_total = public.webhook_reliability_counters.received_total + 1,
        verified_total = public.webhook_reliability_counters.verified_total + 1,
        enqueued_total = public.webhook_reliability_counters.enqueued_total + v_enqueued_count,
        duplicate_total = public.webhook_reliability_counters.duplicate_total + v_dup_count,
        unauthorized_ignored_total = public.webhook_reliability_counters.unauthorized_ignored_total + GREATEST(0, COALESCE(p_ignored_count, 0));

  RETURN jsonb_build_object(
    'receipt_id', v_receipt_id,
    'enqueued_jobs', v_enqueued,
    'duplicate_keys', v_dup_keys,
    'enqueued_count', v_enqueued_count,
    'duplicate_count', v_dup_count
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_enqueue_webhook_batch(jsonb, jsonb, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_enqueue_webhook_batch(jsonb, jsonb, timestamptz, integer) TO service_role;

-- Atomic multi-instance webhook queue worker claim using FOR UPDATE SKIP LOCKED
-- Enforces active worker lease exclusivity AND cross-instance per-conversation ordering.
DROP FUNCTION IF EXISTS public.selliboo_tx_claim_webhook_job(text, integer);
DROP FUNCTION IF EXISTS public.selliboo_tx_claim_webhook_job(text, integer, text, boolean, timestamptz);
CREATE OR REPLACE FUNCTION public.selliboo_tx_claim_webhook_job(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60,
  p_job_id text DEFAULT NULL,
  p_ignore_next_attempt boolean DEFAULT false,
  p_now timestamptz DEFAULT now()
)
RETURNS SETOF public.webhook_queue_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_candidate public.webhook_queue_jobs%ROWTYPE;
  v_updated public.webhook_queue_jobs%ROWTYPE;
  v_now timestamptz := COALESCE(p_now, now());
  v_lease_secs integer := GREATEST(1, LEAST(600, COALESCE(p_lease_seconds, 60)));
  v_lease_token text := 'lease_' || replace(gen_random_uuid()::text, '-', '');
  v_reclaimed boolean := false;
BEGIN
  SELECT j.* INTO v_candidate
  FROM public.webhook_queue_jobs j
  WHERE (p_job_id IS NULL OR j.id = p_job_id)
    AND j.signature_verified = true
    AND j.encrypted_payload IS NOT NULL
    AND (
      (j.status IN ('pending', 'retry_scheduled') AND (p_ignore_next_attempt OR j.next_attempt_at <= v_now))
      OR (j.status = 'processing' AND j.locked_until IS NOT NULL AND j.locked_until <= v_now)
    )
    AND (
      j.conversation_key = ''
      OR NOT EXISTS (
        SELECT 1
        FROM public.webhook_queue_jobs active
        WHERE active.conversation_key = j.conversation_key
          AND active.id <> j.id
          AND active.status = 'processing'
          AND active.locked_until IS NOT NULL
          AND active.locked_until > v_now
      )
    )
  ORDER BY j.sequence_no ASC, j.next_attempt_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_candidate.id IS NULL THEN
    RETURN;
  END IF;

  v_reclaimed := (v_candidate.status = 'processing');

  IF v_reclaimed THEN
    UPDATE public.webhook_job_attempts
    SET status = 'lease_expired',
        finished_at = v_now,
        error_message = COALESCE(error_message, 'Worker lease expired before completion.')
    WHERE job_id = v_candidate.id
      AND status = 'claimed';

    INSERT INTO public.webhook_reliability_counters (scope, crash_recovered_total)
    VALUES ('global', 1)
    ON CONFLICT (scope) DO UPDATE
      SET crash_recovered_total = public.webhook_reliability_counters.crash_recovered_total + 1;
  END IF;

  UPDATE public.webhook_queue_jobs
  SET status = 'processing',
      attempts = attempts + 1,
      locked_by = p_worker_id,
      lease_token = v_lease_token,
      processing_started_at = v_now,
      locked_until = v_now + make_interval(secs => v_lease_secs),
      updated_at = v_now
  WHERE id = v_candidate.id
  RETURNING * INTO v_updated;

  INSERT INTO public.webhook_job_attempts (
    id, job_id, attempt_number, worker_id, lease_token, status, started_at
  ) VALUES (
    'wha_' || replace(gen_random_uuid()::text, '-', ''),
    v_updated.id,
    v_updated.attempts,
    p_worker_id,
    v_lease_token,
    'claimed',
    v_now
  )
  ON CONFLICT (job_id, attempt_number) DO UPDATE
    SET worker_id = EXCLUDED.worker_id,
        lease_token = EXCLUDED.lease_token,
        status = 'claimed',
        started_at = v_now,
        finished_at = NULL,
        error_message = NULL;

  RETURN NEXT v_updated;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_claim_webhook_job(text, integer, text, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_claim_webhook_job(text, integer, text, boolean, timestamptz) TO service_role;

-- Atomic lease-fenced job completion + latency telemetry + DLQ resolution
CREATE OR REPLACE FUNCTION public.selliboo_tx_complete_webhook_job(
  p_job_id text,
  p_lease_token text,
  p_latency_ms integer,
  p_now timestamptz DEFAULT now()
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_job public.webhook_queue_jobs%ROWTYPE;
  v_dlq_open integer := 0;
  v_samples jsonb;
  v_len integer;
BEGIN
  UPDATE public.webhook_queue_jobs
  SET status = 'completed',
      completed_at = v_now,
      locked_by = NULL,
      lease_token = NULL,
      locked_until = NULL,
      last_error = NULL,
      latency_ms = GREATEST(0, COALESCE(p_latency_ms, 0)),
      updated_at = v_now
  WHERE id = p_job_id
    AND status = 'processing'
    AND (p_lease_token IS NULL OR lease_token = p_lease_token)
  RETURNING * INTO v_job;

  IF v_job.id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.webhook_job_attempts
  SET status = 'completed',
      finished_at = v_now,
      latency_ms = GREATEST(0, COALESCE(p_latency_ms, 0)),
      error_message = NULL
  WHERE job_id = v_job.id
    AND attempt_number = v_job.attempts;

  UPDATE public.webhook_dead_letters
  SET resolved_at = v_now,
      resolution_note = COALESCE(resolution_note, 'Resolved via replay completion')
  WHERE job_id = v_job.id
    AND resolved_at IS NULL;

  INSERT INTO public.webhook_reliability_counters (scope, completed_total, latency_samples_ms)
  VALUES ('global', 1, jsonb_build_array(GREATEST(0, COALESCE(p_latency_ms, 0))))
  ON CONFLICT (scope) DO UPDATE
    SET completed_total = public.webhook_reliability_counters.completed_total + 1,
        latency_samples_ms = (
          SELECT CASE
            WHEN jsonb_array_length(arr) > 500
              THEN (SELECT jsonb_agg(val) FROM (
                SELECT val FROM jsonb_array_elements(arr) WITH ORDINALITY AS t(val, ord)
                WHERE ord > jsonb_array_length(arr) - 500
                ORDER BY ord
              ) s)
            ELSE arr
          END
          FROM (
            SELECT COALESCE(public.webhook_reliability_counters.latency_samples_ms, '[]'::jsonb)
              || jsonb_build_array(GREATEST(0, COALESCE(p_latency_ms, 0))) AS arr
          ) x
        );

  SELECT count(*)::integer INTO v_dlq_open
  FROM public.webhook_queue_jobs
  WHERE status = 'dead_letter';

  IF v_dlq_open = 0 THEN
    UPDATE public.webhook_reliability_alerts
    SET resolved_at = v_now,
        updated_at = v_now
    WHERE code = 'dlq_non_empty'
      AND resolved_at IS NULL;
  END IF;

  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_complete_webhook_job(text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_complete_webhook_job(text, text, integer, timestamptz) TO service_role;

-- Atomic lease-fenced job failure: retry_scheduled OR dead_letter vault promotion
CREATE OR REPLACE FUNCTION public.selliboo_tx_fail_webhook_job(
  p_job_id text,
  p_lease_token text,
  p_error text,
  p_retry_delay_ms bigint,
  p_dlq_expires_at timestamptz,
  p_now timestamptz DEFAULT now()
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_job public.webhook_queue_jobs%ROWTYPE;
  v_next timestamptz;
  v_raw_exp timestamptz;
  v_alert_id text;
  v_err text := left(COALESCE(p_error, 'Webhook processor error'), 400);
BEGIN
  SELECT * INTO v_job
  FROM public.webhook_queue_jobs
  WHERE id = p_job_id
    AND status = 'processing'
    AND (p_lease_token IS NULL OR lease_token = p_lease_token)
  FOR UPDATE;

  IF v_job.id IS NULL THEN
    RETURN 'skipped';
  END IF;

  IF v_job.attempts >= v_job.max_attempts THEN
    v_raw_exp := GREATEST(v_job.raw_expires_at, COALESCE(p_dlq_expires_at, v_now + interval '14 days'));

    UPDATE public.webhook_queue_jobs
    SET status = 'dead_letter',
        dead_lettered_at = v_now,
        locked_by = NULL,
        lease_token = NULL,
        locked_until = NULL,
        last_error = v_err,
        raw_expires_at = v_raw_exp,
        updated_at = v_now
    WHERE id = v_job.id;

    UPDATE public.webhook_job_attempts
    SET status = 'dead_letter',
        finished_at = v_now,
        error_message = v_err
    WHERE job_id = v_job.id
      AND attempt_number = v_job.attempts;

    INSERT INTO public.webhook_dead_letters (
      id, job_id, receipt_id, endpoint, provider, tenant_user_id, tenant_slug,
      asset_id, event_kind, idempotency_key, conversation_key,
      attempts, max_attempts, last_error, payload_summary,
      encrypted_payload, raw_expires_at, dead_lettered_at,
      replay_count, resolved_at, resolution_note
    ) VALUES (
      'dlq_' || replace(gen_random_uuid()::text, '-', ''),
      v_job.id, v_job.receipt_id, v_job.endpoint, v_job.provider,
      v_job.tenant_user_id, v_job.tenant_slug, v_job.asset_id,
      v_job.event_kind, v_job.idempotency_key, v_job.conversation_key,
      v_job.attempts, v_job.max_attempts, v_err, v_job.payload_summary,
      v_job.encrypted_payload, v_raw_exp, v_now,
      v_job.replay_count, NULL, NULL
    )
    ON CONFLICT (job_id) DO UPDATE
      SET attempts = EXCLUDED.attempts,
          last_error = EXCLUDED.last_error,
          raw_expires_at = GREATEST(public.webhook_dead_letters.raw_expires_at, EXCLUDED.raw_expires_at),
          dead_lettered_at = v_now,
          replay_count = EXCLUDED.replay_count,
          resolved_at = NULL,
          resolution_note = NULL;

    INSERT INTO public.webhook_reliability_counters (scope, dlq_moved_total)
    VALUES ('global', 1)
    ON CONFLICT (scope) DO UPDATE
      SET dlq_moved_total = public.webhook_reliability_counters.dlq_moved_total + 1;

    SELECT id INTO v_alert_id
    FROM public.webhook_reliability_alerts
    WHERE code = 'dlq_non_empty'
      AND endpoint IS NOT DISTINCT FROM v_job.endpoint
      AND resolved_at IS NULL
    LIMIT 1;

    IF v_alert_id IS NOT NULL THEN
      UPDATE public.webhook_reliability_alerts
      SET occurrence_count = occurrence_count + 1,
          last_seen_at = v_now,
          severity = 'critical',
          message = left('Job ' || v_job.id || ' (' || v_job.provider || ':' || v_job.event_kind || ') moved to DLQ after ' || v_job.attempts || ' attempts: ' || v_err, 320),
          updated_at = v_now
      WHERE id = v_alert_id;
    ELSE
      INSERT INTO public.webhook_reliability_alerts (
        id, code, endpoint, severity, message, occurrence_count, first_seen_at, last_seen_at
      ) VALUES (
        'wal_' || left(replace(gen_random_uuid()::text, '-', ''), 12),
        'dlq_non_empty',
        v_job.endpoint,
        'critical',
        left('Job ' || v_job.id || ' (' || v_job.provider || ':' || v_job.event_kind || ') moved to DLQ after ' || v_job.attempts || ' attempts: ' || v_err, 320),
        1,
        v_now,
        v_now
      );
    END IF;

    RETURN 'dead_letter';
  END IF;

  v_next := v_now + ((GREATEST(1, COALESCE(p_retry_delay_ms, 1000)))::double precision * interval '1 millisecond');

  UPDATE public.webhook_queue_jobs
  SET status = 'retry_scheduled',
      next_attempt_at = v_next,
      locked_by = NULL,
      lease_token = NULL,
      locked_until = NULL,
      last_error = v_err,
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.webhook_job_attempts
  SET status = 'retry_scheduled',
      finished_at = v_now,
      next_attempt_at = v_next,
      error_message = v_err
  WHERE job_id = v_job.id
    AND attempt_number = v_job.attempts;

  INSERT INTO public.webhook_reliability_counters (scope, retry_total)
  VALUES ('global', 1)
  ON CONFLICT (scope) DO UPDATE
    SET retry_total = public.webhook_reliability_counters.retry_total + 1;

  RETURN 'retry_scheduled';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_fail_webhook_job(text, text, text, bigint, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_fail_webhook_job(text, text, text, bigint, timestamptz, timestamptz) TO service_role;

-- Atomic expired worker-lease recovery across all serverless instances
CREATE OR REPLACE FUNCTION public.selliboo_tx_recover_expired_webhook_leases(
  p_now timestamptz DEFAULT now()
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_ids text[] := ARRAY[]::text[];
BEGIN
  WITH reclaimed AS (
    UPDATE public.webhook_queue_jobs
    SET status = 'retry_scheduled',
        next_attempt_at = v_now,
        locked_by = NULL,
        lease_token = NULL,
        locked_until = NULL,
        last_error = 'Worker lease expired — recovered for retry after interruption.',
        updated_at = v_now
    WHERE status = 'processing'
      AND (locked_until IS NULL OR locked_until <= v_now)
    RETURNING id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_ids FROM reclaimed;

  IF array_length(v_ids, 1) IS NOT NULL AND array_length(v_ids, 1) > 0 THEN
    UPDATE public.webhook_job_attempts
    SET status = 'lease_expired',
        finished_at = v_now,
        error_message = COALESCE(error_message, 'Worker lease expired — recovered for retry after interruption.')
    WHERE job_id = ANY(v_ids)
      AND status = 'claimed';

    INSERT INTO public.webhook_reliability_counters (scope, crash_recovered_total)
    VALUES ('global', array_length(v_ids, 1))
    ON CONFLICT (scope) DO UPDATE
      SET crash_recovered_total = public.webhook_reliability_counters.crash_recovered_total + array_length(v_ids, 1);
  END IF;

  RETURN v_ids;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_recover_expired_webhook_leases(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_recover_expired_webhook_leases(timestamptz) TO service_role;

-- Atomic webhook security rejection telemetry + critical/spike alert upsert
CREATE OR REPLACE FUNCTION public.selliboo_tx_record_webhook_reject(
  p_endpoint text,
  p_reason text,
  p_detail text,
  p_spike_threshold integer DEFAULT 10,
  p_now timestamptz DEFAULT now()
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  v_rejects jsonb;
  v_sig_total integer := 0;
  v_alert_code text := NULL;
  v_severity text := 'warning';
  v_msg text := '';
  v_alert_id text;
BEGIN
  INSERT INTO public.webhook_reliability_counters (scope, received_total, rejects_by_reason)
  VALUES ('global', 1, jsonb_build_object(p_reason, 1))
  ON CONFLICT (scope) DO UPDATE
    SET received_total = public.webhook_reliability_counters.received_total + 1,
        rejects_by_reason = jsonb_set(
          COALESCE(public.webhook_reliability_counters.rejects_by_reason, '{}'::jsonb),
          ARRAY[p_reason],
          to_jsonb(COALESCE((public.webhook_reliability_counters.rejects_by_reason->>p_reason)::integer, 0) + 1),
          true
        )
  RETURNING rejects_by_reason INTO v_rejects;

  IF p_reason = 'missing_secret' THEN
    v_alert_code := 'missing_webhook_secret';
    v_severity := 'critical';
    v_msg := left(p_endpoint || ' webhook rejected: ' || COALESCE(p_detail, ''), 320);
  ELSIF p_reason = 'tenant_mismatch' THEN
    v_alert_code := 'tenant_mismatch_detected';
    v_severity := 'critical';
    v_msg := left(p_endpoint || ' webhook tenant/asset mismatch blocked (' || COALESCE(p_detail, '') || ')', 320);
  ELSIF p_reason IN ('invalid_signature', 'malformed_signature', 'missing_signature') THEN
    v_sig_total :=
      COALESCE((v_rejects->>'invalid_signature')::integer, 0) +
      COALESCE((v_rejects->>'malformed_signature')::integer, 0) +
      COALESCE((v_rejects->>'missing_signature')::integer, 0);
    IF v_sig_total >= GREATEST(1, COALESCE(p_spike_threshold, 10)) THEN
      v_alert_code := 'signature_reject_spike';
      v_severity := 'warning';
      v_msg := 'Elevated webhook signature rejects (' || v_sig_total || ' total).';
    END IF;
  END IF;

  IF v_alert_code IS NOT NULL THEN
    SELECT id INTO v_alert_id
    FROM public.webhook_reliability_alerts
    WHERE code = v_alert_code
      AND endpoint IS NOT DISTINCT FROM p_endpoint
      AND resolved_at IS NULL
    LIMIT 1;

    IF v_alert_id IS NOT NULL THEN
      UPDATE public.webhook_reliability_alerts
      SET occurrence_count = occurrence_count + 1,
          last_seen_at = v_now,
          severity = v_severity,
          message = v_msg,
          updated_at = v_now
      WHERE id = v_alert_id;
    ELSE
      INSERT INTO public.webhook_reliability_alerts (
        id, code, endpoint, severity, message, occurrence_count, first_seen_at, last_seen_at
      ) VALUES (
        'wal_' || left(replace(gen_random_uuid()::text, '-', ''), 12),
        v_alert_code,
        p_endpoint,
        v_severity,
        v_msg,
        1,
        v_now,
        v_now
      );
    END IF;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.selliboo_tx_record_webhook_reject(text, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_tx_record_webhook_reject(text, text, text, integer, timestamptz) TO service_role;

-- ============================================================================
-- 6. Grants & PostgREST Schema Cache Reload
-- ============================================================================
REVOKE ALL ON public.meta_token_vault FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.meta_discovery_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.tenant_channel_configs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.impersonation_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_inbox_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_queue_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_idempotency_keys FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_job_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_dead_letters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_reliability_counters FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
NOTIFY pgrst, 'reload schema';

CREATE TABLE IF NOT EXISTS public.inventory_reservations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL,
 product_id text NOT NULL, variant_id text NOT NULL DEFAULT '', quantity integer NOT NULL CHECK(quantity > 0),
 status text NOT NULL DEFAULT 'held' CHECK(status IN ('held','confirmed','cancelled','expired')),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,order_id,product_id,variant_id)
);
GRANT SELECT ON public.inventory_reservations TO authenticated;
GRANT ALL ON public.inventory_reservations TO service_role;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_reservations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_reservations_owner ON public.inventory_reservations;
CREATE POLICY inventory_reservations_owner ON public.inventory_reservations FOR SELECT TO authenticated USING(user_id = auth.uid());
CREATE INDEX IF NOT EXISTS inventory_reservations_active ON public.inventory_reservations(user_id,product_id,variant_id,expires_at) WHERE status='held';
CREATE INDEX IF NOT EXISTS inventory_reservations_order ON public.inventory_reservations(user_id,order_id);
CREATE TABLE IF NOT EXISTS public.inventory_movements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reservation_id uuid REFERENCES public.inventory_reservations(id),
 user_id uuid NOT NULL REFERENCES public.profiles(id), order_id text NOT NULL, product_id text NOT NULL, variant_id text NOT NULL DEFAULT '',
 quantity integer NOT NULL CHECK(quantity > 0), kind text NOT NULL CHECK(kind IN ('reserved','confirmed','cancelled','expired')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(reservation_id,kind)
);
GRANT SELECT ON public.inventory_movements TO authenticated;
GRANT SELECT,INSERT ON public.inventory_movements TO service_role;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_movements_owner ON public.inventory_movements;
CREATE POLICY inventory_movements_owner ON public.inventory_movements FOR SELECT TO authenticated USING(user_id=auth.uid());
CREATE INDEX IF NOT EXISTS inventory_movements_merchant ON public.inventory_movements(user_id,created_at);
CREATE OR REPLACE FUNCTION public.selliboo_inventory_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF (NEW.user_id,NEW.order_id,NEW.product_id,NEW.variant_id,NEW.quantity,NEW.expires_at) IS DISTINCT FROM (OLD.user_id,OLD.order_id,OLD.product_id,OLD.variant_id,OLD.quantity,OLD.expires_at) THEN RAISE EXCEPTION 'RESERVATION_IMMUTABLE'; END IF;
  IF OLD.status <> 'held' AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'RESERVATION_TERMINAL'; END IF;
  NEW.updated_at=now();
 END IF;
 IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
  INSERT INTO public.inventory_movements(reservation_id,user_id,order_id,product_id,variant_id,quantity,kind)
  VALUES(NEW.id,NEW.user_id,NEW.order_id,NEW.product_id,NEW.variant_id,NEW.quantity,CASE WHEN NEW.status='held' THEN 'reserved' ELSE NEW.status END);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_reservation_history ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_history BEFORE INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
-- History insertion needs the reservation to exist first.
DROP TRIGGER inventory_reservation_history ON public.inventory_reservations;
DROP TRIGGER IF EXISTS inventory_reservation_history ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_history AFTER INSERT OR UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_history();
DROP TRIGGER IF EXISTS inventory_reservation_updated ON public.inventory_reservations;
CREATE TRIGGER inventory_reservation_updated BEFORE UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE FUNCTION public.selliboo_expire_inventory_reservations() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE n integer;
BEGIN
 UPDATE public.inventory_reservations SET status='expired' WHERE status='held' AND expires_at<=now();
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_reserve_checkout_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE line record; prod jsonb; variant jsonb; available integer; held bigint;
BEGIN
 IF jsonb_typeof(NEW.payload->'inventoryLines') IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.payload->'inventoryLines') x WHERE COALESCE((x->>'qty')::integer,0)<=0 OR COALESCE(x->>'productId','')='') THEN RAISE EXCEPTION 'INVALID_INVENTORY_QUANTITY'; END IF;
 FOR line IN SELECT x->>'productId' product_id,COALESCE(x->>'variantId','') variant_id,sum((x->>'qty')::integer) qty FROM jsonb_array_elements(NEW.payload->'inventoryLines') x GROUP BY 1,2 ORDER BY 1,2 LOOP
  SELECT payload INTO prod FROM public.tenant_catalog_products WHERE user_id=NEW.user_id AND product_id=line.product_id FOR UPDATE;
  IF NOT FOUND OR COALESCE((prod->>'available')::boolean,false)=false THEN RAISE EXCEPTION 'PRODUCT_UNAVAILABLE'; END IF;
  IF line.variant_id<>'' THEN
   SELECT x INTO variant FROM jsonb_array_elements(COALESCE(prod->'variants','[]')) x WHERE x->>'id'=line.variant_id AND COALESCE((x->>'available')::boolean,false);
   IF variant IS NULL THEN RAISE EXCEPTION 'VARIANT_UNAVAILABLE'; END IF;
   available=(variant->>'stockCount')::integer;
  ELSE available=(prod->>'stockCount')::integer; END IF;
  IF available IS NULL THEN RAISE EXCEPTION 'INVENTORY_NOT_TRACKED'; END IF;
  SELECT COALESCE(sum(quantity),0) INTO held FROM public.inventory_reservations WHERE user_id=NEW.user_id AND product_id=line.product_id AND variant_id=line.variant_id AND status='held' AND expires_at>now();
  IF available-held<line.qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
  INSERT INTO public.inventory_reservations(user_id,order_id,product_id,variant_id,quantity,expires_at)
  VALUES(NEW.user_id,NEW.id,line.product_id,line.variant_id,line.qty,now()+interval '30 minutes');
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS storefront_checkout_reserve ON public.storefront_pending_orders;
CREATE TRIGGER storefront_checkout_reserve AFTER INSERT ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_reserve_checkout_inventory();
CREATE OR REPLACE FUNCTION public.selliboo_finish_inventory(p_user_id uuid,p_order_id text,p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r record; prod jsonb; available integer; variants jsonb;
BEGIN
 IF p_outcome NOT IN ('confirmed','cancelled') THEN RAISE EXCEPTION 'INVALID_INVENTORY_OUTCOME'; END IF;
 -- Always lock products before reservations, in deterministic order.
 PERFORM 1 FROM public.tenant_catalog_products p WHERE p.user_id=p_user_id AND p.product_id IN(SELECT product_id FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id) ORDER BY p.product_id FOR UPDATE;
 FOR r IN SELECT * FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id ORDER BY product_id,variant_id FOR UPDATE LOOP
  IF r.status='confirmed' AND p_outcome='confirmed' THEN CONTINUE; END IF;
  IF p_outcome='cancelled' THEN
   IF r.status='held' THEN UPDATE public.inventory_reservations SET status='cancelled' WHERE id=r.id; END IF;
   CONTINUE;
  END IF;
  IF r.status<>'held' OR r.expires_at<=now() THEN RAISE EXCEPTION 'INVENTORY_RESERVATION_EXPIRED: payment needs merchant reconciliation'; END IF;
  -- Remove this hold before deducting so the inventory guard sees only other reservations.
  UPDATE public.inventory_reservations SET status='confirmed' WHERE id=r.id;
  SELECT payload INTO prod FROM public.tenant_catalog_products WHERE user_id=p_user_id AND product_id=r.product_id;
  IF r.variant_id='' THEN
   available=(prod->>'stockCount')::integer;
   IF available IS NULL OR available<r.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
   prod=jsonb_set(prod,'{stockCount}',to_jsonb(available-r.quantity));
  ELSE
   SELECT (x->>'stockCount')::integer INTO available FROM jsonb_array_elements(prod->'variants') x WHERE x->>'id'=r.variant_id;
   IF available IS NULL OR available<r.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;
   SELECT jsonb_agg(CASE WHEN x->>'id'=r.variant_id THEN jsonb_set(x,'{stockCount}',to_jsonb(available-r.quantity)) ELSE x END ORDER BY ord) INTO variants FROM jsonb_array_elements(prod->'variants') WITH ORDINALITY v(x,ord);
   prod=jsonb_set(prod,'{variants}',variants);
  END IF;
  UPDATE public.tenant_catalog_products SET payload=prod,stock_qty=(prod->>'stockCount')::integer,updated_at=now() WHERE user_id=p_user_id AND product_id=r.product_id;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_payment_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.tx_key LIKE 'ref:%' THEN substring(NEW.tx_key from 5) END);
 IF oid IS NULL THEN RETURN NEW; END IF;
 IF NEW.status='paid' OR NEW.payload->>'status'='paid' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed');
 ELSIF NEW.status='cancelled' OR NEW.payload->>'status'='cancelled' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_payment_transition ON public.tenant_payment_transactions;
CREATE TRIGGER inventory_payment_transition AFTER INSERT OR UPDATE ON public.tenant_payment_transactions FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_payment_transition();
CREATE OR REPLACE FUNCTION public.selliboo_inventory_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF TG_TABLE_NAME='storefront_pending_orders' THEN oid=NEW.id;
 ELSIF TG_TABLE_NAME='tenant_order_records' THEN oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.order_key LIKE 'ref:%' THEN substring(NEW.order_key from 5) END);
 ELSE SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number LIMIT 1; END IF;
 IF oid IS NOT NULL AND (NEW.status='cancelled' OR NEW.payload->>'cancelled'='true') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_pending_cancel ON public.storefront_pending_orders;
CREATE TRIGGER inventory_pending_cancel AFTER UPDATE ON public.storefront_pending_orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
DROP TRIGGER IF EXISTS inventory_pipeline_cancel ON public.tenant_order_records;
CREATE TRIGGER inventory_pipeline_cancel AFTER INSERT OR UPDATE ON public.tenant_order_records FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_order_transition();
CREATE OR REPLACE FUNCTION public.selliboo_guard_inventory_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE hold record; stock integer;
BEGIN
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now()) THEN RAISE EXCEPTION 'PRODUCT_HAS_ACTIVE_RESERVATIONS'; END IF;
  RETURN OLD;
 END IF;
 FOR hold IN SELECT variant_id,sum(quantity) qty FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now() GROUP BY variant_id LOOP
  IF hold.variant_id='' THEN stock=(NEW.payload->>'stockCount')::integer;
  ELSE SELECT (x->>'stockCount')::integer INTO stock FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE x->>'id'=hold.variant_id; END IF;
  IF stock IS NULL OR stock<hold.qty THEN RAISE EXCEPTION 'STOCK_BELOW_ACTIVE_RESERVATIONS'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_catalog_guard ON public.tenant_catalog_products;
CREATE TRIGGER inventory_catalog_guard BEFORE UPDATE OR DELETE ON public.tenant_catalog_products FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_inventory_edit();
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_history(),public.selliboo_expire_inventory_reservations(),public.selliboo_reserve_checkout_inventory(),public.selliboo_finish_inventory(uuid,text,text),public.selliboo_inventory_payment_transition(),public.selliboo_inventory_order_transition(),public.selliboo_guard_inventory_edit() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_expire_inventory_reservations(),public.selliboo_finish_inventory(uuid,text,text) TO service_role;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('selliboo-inventory-expiry','0 * * * *','SELECT public.selliboo_expire_inventory_reservations()');
NOTIFY pgrst,'reload schema';
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_tx_record_checkout_bundle(uuid,jsonb,jsonb,jsonb,text,text,date,bigint,text)'::regprocedure);
 definition=replace(definition,'COALESCE(NULLIF(p_payment_tx->>''id'', ''''), v_order_id)','COALESCE(NULLIF(p_payment_tx->>''key'', ''''), ''ref:'' || v_order_id)');
 definition=replace(definition,'BEGIN'||chr(10)||'  INSERT INTO public.storefront_pending_orders','BEGIN'||chr(10)||'  IF EXISTS(SELECT 1 FROM public.storefront_pending_orders WHERE id=v_order_id) THEN RAISE EXCEPTION ''CHECKOUT_ALREADY_COMMITTED''; END IF;'||chr(10)||'  INSERT INTO public.storefront_pending_orders');
 EXECUTE definition;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_abort_checkout(p_user_id uuid,p_order_id text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=p_user_id AND order_id=p_order_id AND status='confirmed') THEN RAISE EXCEPTION 'CANNOT_CANCEL_CONFIRMED_INVENTORY'; END IF;
 PERFORM public.selliboo_finish_inventory(p_user_id,p_order_id,'cancelled');
 UPDATE public.tenant_payment_transactions SET status='failed',payload=payload||jsonb_build_object('status','failed','paystackStatus','failed'),updated_at=now() WHERE user_id=p_user_id AND tx_key='ref:'||p_order_id AND status<>'paid';
 UPDATE public.storefront_pending_orders SET status='cancelled',payload=payload||jsonb_build_object('status','cancelled'),updated_at=now() WHERE user_id=p_user_id AND id=p_order_id AND status<>'paid';
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_abort_checkout(uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_merchant_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF NEW.status NOT IN ('paid','cancelled') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.status=OLD.status THEN RETURN NEW; END IF;
 SELECT id INTO oid FROM public.storefront_pending_orders WHERE user_id=NEW.user_id AND order_number=NEW.order_number ORDER BY created_at DESC LIMIT 1;
 IF oid IS NOT NULL THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,CASE WHEN NEW.status='paid' THEN 'confirmed' ELSE 'cancelled' END); END IF;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_merchant_order_transition() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS inventory_merchant_order_transition ON public.orders;
CREATE TRIGGER inventory_merchant_order_transition AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.selliboo_inventory_merchant_order_transition();
NOTIFY pgrst,'reload schema';
CREATE OR REPLACE FUNCTION public.selliboo_inventory_payment_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.tx_key LIKE 'ref:%' THEN substring(NEW.tx_key from 5) END);
 IF oid IS NULL THEN RETURN NEW; END IF;
 IF NEW.status IN ('paid','confirmed','overpaid') OR NEW.payload->>'status' IN ('paid','confirmed','overpaid') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed');
 ELSIF NEW.status IN ('cancelled','failed') OR NEW.payload->>'status' IN ('cancelled','failed') THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled'); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.selliboo_inventory_order_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE oid text;
BEGIN
 IF TG_TABLE_NAME='storefront_pending_orders' THEN oid=NEW.id;
 ELSE oid=COALESCE(NULLIF(NEW.payload->>'orderId',''),CASE WHEN NEW.order_key LIKE 'ref:%' THEN substring(NEW.order_key from 5) END); END IF;
 IF oid IS NOT NULL THEN
  IF NEW.status='cancelled' OR NEW.payload->>'cancelled'='true' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'cancelled');
  ELSIF NEW.status='paid' OR NEW.payload->>'autoStage'='paid' THEN PERFORM public.selliboo_finish_inventory(NEW.user_id,oid,'confirmed'); END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_tx_delete_tenant_data(uuid)'::regprocedure);
 definition=replace(definition,'BEGIN'||chr(10),'BEGIN'||chr(10)||'  DELETE FROM public.inventory_movements WHERE user_id=p_user_id;'||chr(10)||'  DELETE FROM public.inventory_reservations WHERE user_id=p_user_id;'||chr(10));
 EXECUTE definition;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_inventory_payment_transition(),public.selliboo_inventory_order_transition() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
CREATE OR REPLACE FUNCTION public.selliboo_guard_inventory_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE hold record; stock integer;
BEGIN
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now()) THEN RAISE EXCEPTION 'PRODUCT_HAS_ACTIVE_RESERVATIONS'; END IF;
  RETURN OLD;
 END IF;
 IF NEW.payload->'stockCount' IS DISTINCT FROM OLD.payload->'stockCount' OR NEW.payload->'variants' IS DISTINCT FROM OLD.payload->'variants' THEN
  IF (NEW.payload->>'inventoryVersion')::bigint IS DISTINCT FROM OLD.version THEN RAISE EXCEPTION 'STALE_INVENTORY_VERSION: refresh the catalog before changing stock'; END IF;
 END IF;
 IF COALESCE((NEW.payload->>'stockCount')::integer,0)<0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE (x->>'stockCount')::integer<0) THEN RAISE EXCEPTION 'NEGATIVE_STOCK'; END IF;
 FOR hold IN SELECT variant_id,sum(quantity) qty FROM public.inventory_reservations WHERE user_id=OLD.user_id AND product_id=OLD.product_id AND status='held' AND expires_at>now() GROUP BY variant_id LOOP
  IF hold.variant_id='' THEN stock=(NEW.payload->>'stockCount')::integer;
  ELSE SELECT (x->>'stockCount')::integer INTO stock FROM jsonb_array_elements(COALESCE(NEW.payload->'variants','[]')) x WHERE x->>'id'=hold.variant_id; END IF;
  IF stock IS NULL OR stock<hold.qty THEN RAISE EXCEPTION 'STOCK_BELOW_ACTIVE_RESERVATIONS'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.selliboo_finish_inventory(uuid,text,text)'::regprocedure);
 definition=replace(definition,'SELECT payload INTO prod FROM public.tenant_catalog_products','SELECT payload || jsonb_build_object(''inventoryVersion'',version) INTO prod FROM public.tenant_catalog_products');
 EXECUTE definition;
END $$;
REVOKE EXECUTE ON FUNCTION public.selliboo_guard_inventory_edit(),public.selliboo_finish_inventory(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_finish_inventory(uuid,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
DO $$ DECLARE definition text; BEGIN
 definition=replace(pg_get_functiondef('public.selliboo_tx_record_checkout_bundle(uuid,jsonb,jsonb,jsonb,text,text,date,bigint,text)'::regprocedure),chr(13),'');
 IF position('CHECKOUT_ALREADY_COMMITTED' in definition)=0 THEN
  definition=replace(definition,'BEGIN'||chr(10)||'  INSERT INTO public.storefront_pending_orders','BEGIN'||chr(10)||'  IF EXISTS(SELECT 1 FROM public.storefront_pending_orders WHERE id=v_order_id) THEN RAISE EXCEPTION ''CHECKOUT_ALREADY_COMMITTED''; END IF;'||chr(10)||'  INSERT INTO public.storefront_pending_orders');
 END IF;
 EXECUTE definition;
 definition=replace(pg_get_functiondef('public.selliboo_tx_delete_tenant_data(uuid)'::regprocedure),chr(13),'');
 IF position('inventory_movements' in definition)=0 THEN
  definition=replace(definition,'BEGIN'||chr(10),'BEGIN'||chr(10)||'  DELETE FROM public.inventory_movements WHERE user_id=p_user_id;'||chr(10)||'  DELETE FROM public.inventory_reservations WHERE user_id=p_user_id;'||chr(10));
 END IF;
 EXECUTE definition;
END $$;
NOTIFY pgrst,'reload schema';
REVOKE UPDATE, DELETE ON public.inventory_movements FROM service_role;
CREATE TABLE IF NOT EXISTS public.payment_refunds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 payment_key text NOT NULL,
 transaction_reference text NOT NULL,
 idempotency_key text NOT NULL,
 amount integer NOT NULL CHECK (amount > 0),
 status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','submitted','unknown','processed','failed')),
 provider_refund_id text,
 reason text NOT NULL DEFAULT '',
 failure_reason text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 version bigint NOT NULL DEFAULT 1,
 UNIQUE (user_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_refunds_provider_id_unique ON public.payment_refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL;
-- At most one refund in flight per payment, enforced by the database itself.
CREATE UNIQUE INDEX IF NOT EXISTS payment_refunds_one_in_flight ON public.payment_refunds(user_id, payment_key) WHERE status IN ('reserved','submitted','unknown');
CREATE INDEX IF NOT EXISTS payment_refunds_reference ON public.payment_refunds(lower(transaction_reference));
GRANT SELECT ON public.payment_refunds TO authenticated;
GRANT ALL ON public.payment_refunds TO service_role;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_refunds_owner_read ON public.payment_refunds;
CREATE POLICY payment_refunds_owner_read ON public.payment_refunds FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP TRIGGER IF EXISTS payment_refunds_updated ON public.payment_refunds;
CREATE TRIGGER payment_refunds_updated BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS trg_payment_refunds_version ON public.payment_refunds;
CREATE TRIGGER trg_payment_refunds_version BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();

CREATE OR REPLACE FUNCTION public.selliboo_guard_refund_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF (NEW.user_id,NEW.payment_key,NEW.transaction_reference,NEW.idempotency_key,NEW.amount) IS DISTINCT FROM (OLD.user_id,OLD.payment_key,OLD.transaction_reference,OLD.idempotency_key,OLD.amount) THEN RAISE EXCEPTION 'REFUND_IMMUTABLE'; END IF;
 IF OLD.status IN ('processed','failed') AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION 'REFUND_TERMINAL'; END IF;
 IF OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN RAISE EXCEPTION 'REFUND_PROVIDER_ID_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS payment_refunds_guard ON public.payment_refunds;
CREATE TRIGGER payment_refunds_guard BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_refund_transition();

-- Atomically reserve refundable balance. Locks the payment row so concurrent requests serialize.
CREATE OR REPLACE FUNCTION public.selliboo_reserve_refund(p_user_id uuid, p_payment_key text, p_amount integer, p_idempotency_key text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE pay record; paid integer; ref text; held bigint; existing public.payment_refunds; created public.payment_refunds;
BEGIN
 SELECT * INTO pay FROM public.tenant_payment_transactions WHERE user_id=p_user_id AND tx_key=p_payment_key FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','rejected','code','PAYMENT_NOT_FOUND'); END IF;
 SELECT * INTO existing FROM public.payment_refunds WHERE user_id=p_user_id AND idempotency_key=p_idempotency_key;
 IF FOUND THEN RETURN jsonb_build_object('outcome','duplicate','refund',to_jsonb(existing)); END IF;
 IF EXISTS (SELECT 1 FROM public.payment_refunds WHERE user_id=p_user_id AND payment_key=p_payment_key AND status IN ('reserved','submitted','unknown')) THEN
  RETURN jsonb_build_object('outcome','rejected','code','REFUND_IN_FLIGHT');
 END IF;
 paid=COALESCE((pay.payload->>'amountPaid')::integer,0);
 ref=COALESCE(NULLIF(pay.payload->>'reference',''),pay.reference,'');
 IF paid<=0 OR ref='' THEN RETURN jsonb_build_object('outcome','rejected','code','PAYMENT_NOT_REFUNDABLE'); END IF;
 -- Confirmed refunds recorded before this ledger existed still count against the balance.
 SELECT GREATEST(COALESCE(sum(amount) FILTER (WHERE status='processed'),0),COALESCE((pay.payload->>'refundAmount')::integer,0)) INTO held
  FROM public.payment_refunds WHERE user_id=p_user_id AND payment_key=p_payment_key;
 IF p_amount<=0 OR p_amount>paid-held THEN
  RETURN jsonb_build_object('outcome','rejected','code','REFUND_EXCEEDS_REMAINING','remaining',GREATEST(0,paid-held));
 END IF;
 INSERT INTO public.payment_refunds(user_id,payment_key,transaction_reference,idempotency_key,amount,reason)
 VALUES(p_user_id,p_payment_key,ref,p_idempotency_key,p_amount,COALESCE(p_reason,'')) RETURNING * INTO created;
 RETURN jsonb_build_object('outcome','reserved','refund',to_jsonb(created),'remaining',paid-held-p_amount);
END $$;

-- Record the result of the Paystack submission call. A webhook may already have finished the row.
CREATE OR REPLACE FUNCTION public.selliboo_record_refund_submission(p_refund_id uuid, p_result text, p_provider_refund_id text, p_failure text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.payment_refunds;
BEGIN
 SELECT * INTO r FROM public.payment_refunds WHERE id=p_refund_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_NOT_FOUND'; END IF;
 IF r.status IN ('processed','failed') THEN RETURN to_jsonb(r); END IF;
 IF p_result='accepted' THEN
  UPDATE public.payment_refunds SET status=CASE WHEN status='reserved' OR status='unknown' THEN 'submitted' ELSE status END,
   provider_refund_id=COALESCE(provider_refund_id,p_provider_refund_id) WHERE id=p_refund_id RETURNING * INTO r;
 ELSIF p_result='rejected' AND r.provider_refund_id IS NULL THEN
  UPDATE public.payment_refunds SET status='failed',failure_reason=left(COALESCE(p_failure,''),300) WHERE id=p_refund_id RETURNING * INTO r;
 ELSIF p_result='unknown' AND r.status='reserved' THEN
  UPDATE public.payment_refunds SET status='unknown',failure_reason=left(COALESCE(p_failure,''),300) WHERE id=p_refund_id RETURNING * INTO r;
 END IF;
 RETURN to_jsonb(r);
END $$;

-- Apply a provider event (webhook or reconciliation read). Idempotent; adopts an in-flight reservation
-- when the event arrives before the submission response recorded the provider id.
CREATE OR REPLACE FUNCTION public.selliboo_apply_refund_provider_event(p_transaction_reference text, p_provider_refund_id text, p_amount integer, p_status text, p_failure text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.payment_refunds; confirmed bigint; target text;
BEGIN
 IF p_status NOT IN ('processed','failed','pending') THEN RAISE EXCEPTION 'INVALID_REFUND_STATUS'; END IF;
 SELECT * INTO r FROM public.payment_refunds WHERE provider_refund_id=p_provider_refund_id FOR UPDATE;
 IF NOT FOUND THEN
  SELECT * INTO r FROM public.payment_refunds WHERE lower(transaction_reference)=lower(p_transaction_reference)
   AND provider_refund_id IS NULL AND status IN ('reserved','submitted','unknown') AND amount=p_amount
   ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unmatched'); END IF;
  UPDATE public.payment_refunds SET provider_refund_id=p_provider_refund_id WHERE id=r.id RETURNING * INTO r;
 END IF;
 IF r.status IN ('processed','failed') THEN
  RETURN jsonb_build_object('outcome','duplicate','refund',to_jsonb(r));
 END IF;
 target=CASE p_status WHEN 'pending' THEN 'submitted' ELSE p_status END;
 UPDATE public.payment_refunds SET status=target,failure_reason=CASE WHEN target='failed' THEN left(COALESCE(p_failure,''),300) ELSE failure_reason END
  WHERE id=r.id RETURNING * INTO r;
 SELECT COALESCE(sum(amount),0) INTO confirmed FROM public.payment_refunds WHERE user_id=r.user_id AND payment_key=r.payment_key AND status='processed';
 RETURN jsonb_build_object('outcome','applied','refund',to_jsonb(r),'confirmedTotal',confirmed);
END $$;

REVOKE ALL ON FUNCTION public.selliboo_reserve_refund(uuid,text,integer,text,text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.selliboo_record_refund_submission(uuid,text,text,text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.selliboo_apply_refund_provider_event(text,text,integer,text,text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_reserve_refund(uuid,text,integer,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.selliboo_record_refund_submission(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.selliboo_apply_refund_provider_event(text,text,integer,text,text) TO service_role;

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
