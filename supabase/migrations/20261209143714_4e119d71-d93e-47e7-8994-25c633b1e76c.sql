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
 UNIQUE (user_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_refunds_provider_id_unique ON public.payment_refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payment_refunds_one_in_flight ON public.payment_refunds(user_id, payment_key) WHERE status IN ('reserved','submitted','unknown');
CREATE INDEX IF NOT EXISTS payment_refunds_reference ON public.payment_refunds(lower(transaction_reference));
GRANT SELECT ON public.payment_refunds TO authenticated;
GRANT ALL ON public.payment_refunds TO service_role;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_refunds_owner_read ON public.payment_refunds;
CREATE POLICY payment_refunds_owner_read ON public.payment_refunds FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP TRIGGER IF EXISTS payment_refunds_updated ON public.payment_refunds;
CREATE TRIGGER payment_refunds_updated BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.selliboo_guard_refund_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF (NEW.user_id,NEW.payment_key,NEW.transaction_reference,NEW.idempotency_key,NEW.amount) IS DISTINCT FROM (OLD.user_id,OLD.payment_key,OLD.transaction_reference,OLD.idempotency_key,OLD.amount) THEN RAISE EXCEPTION 'REFUND_IMMUTABLE'; END IF;
 IF OLD.status IN ('processed','failed') AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION 'REFUND_TERMINAL'; END IF;
 IF OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN RAISE EXCEPTION 'REFUND_PROVIDER_ID_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS payment_refunds_guard ON public.payment_refunds;
CREATE TRIGGER payment_refunds_guard BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.selliboo_guard_refund_transition();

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
 SELECT GREATEST(COALESCE(sum(amount) FILTER (WHERE status='processed'),0),COALESCE((pay.payload->>'refundAmount')::integer,0)) INTO held
  FROM public.payment_refunds WHERE user_id=p_user_id AND payment_key=p_payment_key;
 IF p_amount<=0 OR p_amount>paid-held THEN
  RETURN jsonb_build_object('outcome','rejected','code','REFUND_EXCEEDS_REMAINING','remaining',GREATEST(0,paid-held));
 END IF;
 INSERT INTO public.payment_refunds(user_id,payment_key,transaction_reference,idempotency_key,amount,reason)
 VALUES(p_user_id,p_payment_key,ref,p_idempotency_key,p_amount,COALESCE(p_reason,'')) RETURNING * INTO created;
 RETURN jsonb_build_object('outcome','reserved','refund',to_jsonb(created),'remaining',paid-held-p_amount);
END $$;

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