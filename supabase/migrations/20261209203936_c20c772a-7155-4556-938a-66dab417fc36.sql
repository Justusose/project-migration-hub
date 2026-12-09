CREATE TABLE public.platform_staff (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('super_admin','support','moderator','finance')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  granted_by uuid,
  reason text NOT NULL DEFAULT '',
  emergency_expires_at timestamptz,
  suspended_at timestamptz,
  revoked_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_staff_status_idx ON public.platform_staff (status, role);
GRANT SELECT ON public.platform_staff TO authenticated;
GRANT ALL ON public.platform_staff TO service_role;
ALTER TABLE public.platform_staff ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff read own staff row" ON public.platform_staff FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE TRIGGER trg_platform_staff_updated BEFORE UPDATE ON public.platform_staff FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.platform_staff_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('super_admin','support','moderator','finance')),
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL,
  reason text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_staff_invites_email_idx ON public.platform_staff_invites (lower(email));
GRANT ALL ON public.platform_staff_invites TO service_role;
ALTER TABLE public.platform_staff_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY "No client access to staff invites" ON public.platform_staff_invites FOR SELECT TO authenticated USING (false);

INSERT INTO public.platform_staff (user_id, email, role, status, reason)
SELECT ur.user_id, COALESCE(u.email,''),
  CASE WHEN bool_or(ur.role = 'admin') THEN 'super_admin' ELSE 'moderator' END,
  'active', 'Migrated from legacy role assignment'
FROM public.user_roles ur JOIN auth.users u ON u.id = ur.user_id
WHERE ur.role IN ('admin','moderator')
GROUP BY ur.user_id, u.email
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION private.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN _role = 'admin' THEN EXISTS (
      SELECT 1 FROM public.platform_staff s WHERE s.user_id = _user_id AND s.status = 'active'
        AND s.role = 'super_admin' AND (s.emergency_expires_at IS NULL OR s.emergency_expires_at > now()))
    WHEN _role = 'moderator' THEN EXISTS (
      SELECT 1 FROM public.platform_staff s WHERE s.user_id = _user_id AND s.status = 'active'
        AND (s.emergency_expires_at IS NULL OR s.emergency_expires_at > now()))
    ELSE EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
  END
$$;

-- Atomic staff status change that never removes the last active Super Admin
CREATE OR REPLACE FUNCTION public.selliboo_set_staff_status(p_actor uuid, p_target uuid, p_status text, p_role text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.platform_staff;
  v_remaining int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('selliboo_platform_staff'));
  SELECT * INTO v_row FROM public.platform_staff WHERE user_id = p_target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF p_status NOT IN ('active','suspended','revoked') THEN RETURN jsonb_build_object('ok', false, 'error', 'bad_status'); END IF;
  IF p_role IS NOT NULL AND p_role NOT IN ('super_admin','support','moderator','finance') THEN RETURN jsonb_build_object('ok', false, 'error', 'bad_role'); END IF;
  IF v_row.status = 'revoked' AND p_status = 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'revoked_requires_invite'); END IF;
  IF v_row.role = 'super_admin' AND v_row.status = 'active' AND (p_status <> 'active' OR COALESCE(p_role, v_row.role) <> 'super_admin') THEN
    SELECT count(*) INTO v_remaining FROM public.platform_staff
      WHERE status = 'active' AND role = 'super_admin' AND user_id <> p_target AND emergency_expires_at IS NULL;
    IF v_remaining = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'last_super_admin'); END IF;
  END IF;
  UPDATE public.platform_staff SET
    status = p_status,
    role = COALESCE(p_role, role),
    reason = COALESCE(NULLIF(p_reason,''), reason),
    suspended_at = CASE WHEN p_status = 'suspended' THEN now() WHEN p_status = 'active' THEN NULL ELSE suspended_at END,
    revoked_at = CASE WHEN p_status = 'revoked' THEN now() ELSE revoked_at END,
    version = version + 1
  WHERE user_id = p_target;
  INSERT INTO public.admin_audit_log (admin_id, action, target_type, target_id, details, severity, before_state, after_state)
  VALUES (p_actor, 'staff_' || p_status, 'platform_staff', p_target::text, COALESCE(p_reason,''), 'critical',
    jsonb_build_object('role', v_row.role, 'status', v_row.status),
    jsonb_build_object('role', COALESCE(p_role, v_row.role), 'status', p_status));
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.selliboo_set_staff_status(uuid, uuid, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_set_staff_status(uuid, uuid, text, text, text) TO service_role;

-- Break-glass: only the database owner (SQL editor) can run this. Time-limited and audited.
CREATE OR REPLACE FUNCTION private.grant_emergency_super_admin(p_email text, p_reason text, p_minutes int DEFAULT 120)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user uuid;
  v_exp timestamptz;
BEGIN
  IF length(trim(COALESCE(p_reason,''))) < 10 THEN RAISE EXCEPTION 'A documented reason (10+ characters) is required'; END IF;
  SELECT id INTO v_user FROM auth.users WHERE lower(email) = lower(trim(p_email));
  IF v_user IS NULL THEN RAISE EXCEPTION 'No account uses that email'; END IF;
  v_exp := now() + make_interval(mins => LEAST(GREATEST(COALESCE(p_minutes,120), 15), 240));
  INSERT INTO public.platform_staff (user_id, email, role, status, reason, emergency_expires_at)
  VALUES (v_user, lower(trim(p_email)), 'super_admin', 'active', 'EMERGENCY: ' || p_reason, v_exp)
  ON CONFLICT (user_id) DO UPDATE SET role = 'super_admin', status = 'active', reason = 'EMERGENCY: ' || p_reason,
    emergency_expires_at = v_exp, suspended_at = NULL, version = public.platform_staff.version + 1;
  INSERT INTO public.admin_audit_log (admin_id, action, target_type, target_id, details, severity, after_state)
  VALUES (v_user, 'emergency_access_granted', 'platform_staff', v_user::text, p_reason, 'critical',
    jsonb_build_object('expires_at', v_exp, 'granted_by_db_role', current_user));
  RETURN jsonb_build_object('user_id', v_user, 'expires_at', v_exp);
END $$;
REVOKE ALL ON FUNCTION private.grant_emergency_super_admin(text, text, int) FROM public, anon, authenticated, service_role;

ALTER TABLE public.impersonation_sessions
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'read_only',
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ticket_ref text NOT NULL DEFAULT '';