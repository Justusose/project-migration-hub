-- Selliboo Incremental PostgreSQL Upgrade: Durable Webhook Inbox & Queue (v1 -> v2)
-- Use this script if you ALREADY applied the initial enterprise schema (v1).
-- Fully idempotent: safe to re-run without touching existing storefront, Meta,
-- or control-plane data. Run in Supabase SQL Editor or via Lovable.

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
-- Grants & PostgREST Schema Cache Reload (Webhook Tables)
-- ============================================================================
REVOKE ALL ON public.webhook_inbox_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_queue_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_idempotency_keys FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_job_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_dead_letters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.webhook_reliability_counters FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON TABLE
  public.webhook_inbox_receipts,
  public.webhook_queue_jobs,
  public.webhook_idempotency_keys,
  public.webhook_job_attempts,
  public.webhook_dead_letters,
  public.webhook_reliability_counters,
  public.webhook_reliability_alerts
  TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
NOTIFY pgrst, 'reload schema';
