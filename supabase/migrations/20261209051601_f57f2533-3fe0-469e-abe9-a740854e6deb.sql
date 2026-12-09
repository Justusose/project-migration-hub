CREATE TABLE public.merchant_payout_accounts (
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
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.merchant_payout_accounts TO authenticated;
GRANT ALL ON public.merchant_payout_accounts TO service_role;
ALTER TABLE public.merchant_payout_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_payout_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY merchant_payout_accounts_owner_read ON public.merchant_payout_accounts
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE UNIQUE INDEX merchant_payout_accounts_subaccount_unique
  ON public.merchant_payout_accounts (lower(subaccount_code));
CREATE INDEX merchant_payout_accounts_status_idx
  ON public.merchant_payout_accounts (user_id, status);
CREATE TRIGGER trg_merchant_payout_accounts_updated
  BEFORE UPDATE ON public.merchant_payout_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.merchant_payout_account_history (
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
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.merchant_payout_account_history TO authenticated;
GRANT ALL ON public.merchant_payout_account_history TO service_role;
ALTER TABLE public.merchant_payout_account_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_payout_account_history FORCE ROW LEVEL SECURITY;
CREATE POLICY merchant_payout_account_history_owner_read ON public.merchant_payout_account_history
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE INDEX merchant_payout_account_history_user_idx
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
CREATE TRIGGER trg_merchant_payout_history_immutable
  BEFORE UPDATE ON public.merchant_payout_account_history
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_payout_account_history();

CREATE TABLE public.merchant_security_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind = 'payout_account_changed'),
  title text NOT NULL,
  body text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.merchant_security_notifications TO authenticated;
GRANT ALL ON public.merchant_security_notifications TO service_role;
ALTER TABLE public.merchant_security_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_security_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY merchant_security_notifications_owner_read ON public.merchant_security_notifications
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR (SELECT public.selliboo_is_admin()));
CREATE INDEX merchant_security_notifications_user_idx
  ON public.merchant_security_notifications (user_id, created_at DESC);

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