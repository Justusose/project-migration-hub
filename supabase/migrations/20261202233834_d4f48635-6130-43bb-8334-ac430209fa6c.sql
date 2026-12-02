CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');

CREATE TABLE public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);
GRANT SELECT, INSERT, DELETE ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
$$;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;

CREATE POLICY "Own or admin read roles" ON public.user_roles FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins add roles" ON public.user_roles FOR INSERT TO authenticated
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins remove roles" ON public.user_roles FOR DELETE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')));

CREATE TABLE public.workspace_controls (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'free',
  status text NOT NULL DEFAULT 'active',
  bonus_ad_days integer NOT NULL DEFAULT 0,
  admin_notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_controls TO authenticated;
GRANT ALL ON public.workspace_controls TO service_role;
ALTER TABLE public.workspace_controls ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or admin read controls" ON public.workspace_controls FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins insert controls" ON public.workspace_controls FOR INSERT TO authenticated
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins update controls" ON public.workspace_controls FOR UPDATE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin'))) WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins delete controls" ON public.workspace_controls FOR DELETE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')));
CREATE TRIGGER workspace_controls_updated BEFORE UPDATE ON public.workspace_controls FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.validate_workspace_controls() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.plan NOT IN ('free','starter','growth','pro') THEN RAISE EXCEPTION 'Invalid plan %', NEW.plan; END IF;
  IF NEW.status NOT IN ('active','suspended') THEN RAISE EXCEPTION 'Invalid status %', NEW.status; END IF;
  IF NEW.bonus_ad_days < 0 THEN RAISE EXCEPTION 'Bonus ad days cannot be negative'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER workspace_controls_validate BEFORE INSERT OR UPDATE ON public.workspace_controls FOR EACH ROW EXECUTE FUNCTION public.validate_workspace_controls();

INSERT INTO public.workspace_controls (user_id) SELECT id FROM public.profiles ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.handle_new_profile_controls() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN INSERT INTO public.workspace_controls (user_id) VALUES (NEW.id) ON CONFLICT DO NOTHING; RETURN NEW; END; $$;
REVOKE EXECUTE ON FUNCTION public.handle_new_profile_controls() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_profile_created_controls AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.handle_new_profile_controls();

CREATE TABLE public.admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL DEFAULT auth.uid(),
  action text NOT NULL,
  target_type text NOT NULL DEFAULT '',
  target_id text NOT NULL DEFAULT '',
  details text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_log_created_idx ON public.admin_audit_log (created_at DESC);
GRANT SELECT, INSERT ON public.admin_audit_log TO authenticated;
GRANT ALL ON public.admin_audit_log TO service_role;
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read audit" ON public.admin_audit_log FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Admins write audit" ON public.admin_audit_log FOR INSERT TO authenticated
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')) AND admin_id = (select auth.uid()));

-- profiles: admin read/update/delete
DROP POLICY "Own profile read" ON public.profiles;
DROP POLICY "Own profile update" ON public.profiles;
CREATE POLICY "Own or admin profile read" ON public.profiles FOR SELECT TO authenticated
  USING ((select auth.uid()) = id OR (select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY "Own or admin profile update" ON public.profiles FOR UPDATE TO authenticated
  USING ((select auth.uid()) = id OR (select public.has_role((select auth.uid()), 'admin')))
  WITH CHECK ((select auth.uid()) = id OR (select public.has_role((select auth.uid()), 'admin')));

-- split owner ALL policies into per-command with admin access
DO $$
DECLARE t text; old text;
BEGIN
  FOR t, old IN SELECT * FROM (VALUES
    ('customers','Own customers'),('orders','Own orders'),('products','Own products'),
    ('conversations','Own conversations'),('messages','Own messages'),('follow_ups','Own follow ups')) v(t, old)
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', old, t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), ''admin'')))', 'Owner or admin read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id)', 'Owner insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), ''admin''))) WITH CHECK ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), ''admin'')))', 'Owner or admin update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), ''admin'')))', 'Owner or admin delete', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (user_id)', t || '_user_id_idx', t);
  END LOOP;
END $$;

DROP POLICY "Owners can view their connections" ON public.social_connections;
CREATE POLICY "Owners or admins view connections" ON public.social_connections FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id OR (select public.has_role((select auth.uid()), 'admin')));

INSERT INTO public.user_roles (user_id, role)
SELECT id, 'admin' FROM auth.users WHERE email = 'contact.impulsestudio@gmail.com'
ON CONFLICT DO NOTHING;