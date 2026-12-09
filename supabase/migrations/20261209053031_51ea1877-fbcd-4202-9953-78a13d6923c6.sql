ALTER TABLE public.merchant_payout_accounts ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.merchant_payout_account_history ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
ALTER TABLE public.merchant_security_notifications ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
DROP TRIGGER IF EXISTS trg_merchant_payout_accounts_updated ON public.merchant_payout_accounts;
CREATE TRIGGER trg_merchant_payout_accounts_updated
  BEFORE UPDATE ON public.merchant_payout_accounts
  FOR EACH ROW EXECUTE FUNCTION public.selliboo_bump_version();