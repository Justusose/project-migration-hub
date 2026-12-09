-- Selliboo Incremental PostgreSQL Upgrade: Immutable Customer Identities (v2 -> v3)
-- Use this script if you ALREADY applied the enterprise schema (v1 or v2).
-- Replaces name-based contact keys with immutable (user_id, provider, asset_id, provider_scoped_id)
-- customer identities and binds inbox conversations directly to customer_identity_id.
-- Fully idempotent: safe to run repeatedly in Supabase SQL Editor or via Lovable.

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

-- Safely backfill legacy name-keyed rows (e.g. 'instagram:ada buyer') without overwriting
-- any already-migrated scoped row. Display name becomes a mutable attribute, never a key.
UPDATE public.tenant_external_contacts AS t
SET
  provider = CASE
    WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%insta%' THEN 'instagram'
    WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%face%'
      OR lower(split_part(t.contact_key, ':', 1)) LIKE '%messenger%' THEN 'facebook'
    WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%tiktok%' THEN 'tiktok'
    ELSE 'whatsapp'
  END,
  asset_id = COALESCE(NULLIF(trim(t.asset_id), ''), 'default'),
  provider_scoped_id = trim(t.external_id),
  display_name = CASE
    WHEN trim(t.display_name) <> '' THEN t.display_name
    WHEN t.contact_key NOT LIKE 'v2:%' AND position(':' in t.contact_key) > 0
      THEN trim(substring(t.contact_key from position(':' in t.contact_key) + 1))
    ELSE ''
  END
WHERE t.provider_scoped_id = ''
  AND trim(t.external_id) <> ''
  AND NOT EXISTS (
    SELECT 1
    FROM public.tenant_external_contacts AS dup
    WHERE dup.id <> t.id
      AND dup.user_id = t.user_id
      AND dup.asset_id = COALESCE(NULLIF(trim(t.asset_id), ''), 'default')
      AND dup.provider_scoped_id = trim(t.external_id)
      AND dup.provider = CASE
        WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%insta%' THEN 'instagram'
        WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%face%'
          OR lower(split_part(t.contact_key, ':', 1)) LIKE '%messenger%' THEN 'facebook'
        WHEN lower(split_part(t.contact_key, ':', 1)) LIKE '%tiktok%' THEN 'tiktok'
        ELSE 'whatsapp'
      END
  );

CREATE UNIQUE INDEX IF NOT EXISTS tenant_external_contacts_scoped_uidx
  ON public.tenant_external_contacts (user_id, provider, asset_id, provider_scoped_id)
  WHERE provider_scoped_id <> '';
CREATE INDEX IF NOT EXISTS tenant_external_contacts_convo_idx
  ON public.tenant_external_contacts (user_id, conversation_id)
  WHERE conversation_id IS NOT NULL AND conversation_id <> '';
CREATE INDEX IF NOT EXISTS tenant_external_contacts_display_idx
  ON public.tenant_external_contacts (user_id, provider, asset_id, lower(trim(display_name)));

DROP TRIGGER IF EXISTS trg_tenant_external_contacts_immutable ON public.tenant_external_contacts;
CREATE TRIGGER trg_tenant_external_contacts_immutable
  BEFORE UPDATE ON public.tenant_external_contacts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_customer_identity_immutable();

ALTER TABLE public.tenant_inbox_threads
  ADD COLUMN IF NOT EXISTS customer_identity_id text REFERENCES public.tenant_external_contacts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS asset_id text,
  ADD COLUMN IF NOT EXISTS provider_scoped_id text;
CREATE INDEX IF NOT EXISTS tenant_inbox_threads_identity_idx
  ON public.tenant_inbox_threads (user_id, customer_identity_id)
  WHERE customer_identity_id IS NOT NULL;

GRANT ALL ON TABLE public.tenant_external_contacts, public.tenant_inbox_threads TO service_role;
NOTIFY pgrst, 'reload schema';
