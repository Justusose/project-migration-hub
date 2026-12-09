ALTER TABLE public.payment_refunds ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.payment_refunds FORCE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS trg_payment_refunds_version ON public.payment_refunds;
CREATE TRIGGER trg_payment_refunds_version BEFORE UPDATE ON public.payment_refunds FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();