CREATE TABLE public.oauth_sessions (
 nonce text PRIMARY KEY CHECK (length(nonce) = 32),
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 channel text NOT NULL,
 state_digest text NOT NULL CHECK (length(state_digest) = 64),
 encrypted_pkce_verifier text,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.oauth_sessions TO service_role;
REVOKE ALL ON public.oauth_sessions FROM anon, authenticated;
ALTER TABLE public.oauth_sessions ENABLE ROW LEVEL SECURITY;
CREATE INDEX oauth_sessions_expiry_idx ON public.oauth_sessions(expires_at);
CREATE FUNCTION public.selliboo_consume_oauth_session(p_nonce text, p_user_id uuid, p_channel text, p_state_digest text)
RETURNS TABLE(encrypted_pkce_verifier text)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
 UPDATE public.oauth_sessions s
 SET consumed_at = clock_timestamp(), updated_at = clock_timestamp()
 WHERE s.nonce = p_nonce AND s.user_id = p_user_id AND s.channel = p_channel
 AND s.state_digest = p_state_digest AND s.consumed_at IS NULL AND s.expires_at > clock_timestamp()
 RETURNING s.encrypted_pkce_verifier;
$$;
REVOKE ALL ON FUNCTION public.selliboo_consume_oauth_session(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_consume_oauth_session(text, uuid, text, text) TO service_role;