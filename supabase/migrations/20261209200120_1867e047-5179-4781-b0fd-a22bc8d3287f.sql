CREATE TABLE public.scheduler_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('post','follow_up','reminder','template_notification','sync')),
 source_id text NOT NULL, platform text NOT NULL CHECK(platform IN ('facebook','instagram','whatsapp','tiktok')),
 run_at timestamptz NOT NULL, timezone text NOT NULL DEFAULT 'Africa/Lagos',
 status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','paused','cancelled','processing','succeeded','blocked','unknown','failed')),
 revision integer NOT NULL DEFAULT 1, attempts integer NOT NULL DEFAULT 0,
 lease_token uuid, lease_until timestamptz, provider_id text, result jsonb, last_error text,
 approved_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,kind,source_id,platform)
);
GRANT SELECT ON public.scheduler_jobs TO authenticated;
GRANT ALL ON public.scheduler_jobs TO service_role;
ALTER TABLE public.scheduler_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduler_jobs_read ON public.scheduler_jobs FOR SELECT TO authenticated USING ((select auth.uid())=user_id OR (select public.has_role((select auth.uid()),'admin')));
CREATE INDEX scheduler_jobs_due ON public.scheduler_jobs(status,run_at);
CREATE INDEX scheduler_jobs_owner ON public.scheduler_jobs(user_id);
CREATE TABLE public.scheduler_job_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid NOT NULL REFERENCES public.scheduler_jobs(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE, status text NOT NULL, revision integer NOT NULL, detail text, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.scheduler_job_history TO authenticated;
GRANT ALL ON public.scheduler_job_history TO service_role;
ALTER TABLE public.scheduler_job_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduler_history_read ON public.scheduler_job_history FOR SELECT TO authenticated USING ((select auth.uid())=user_id OR (select public.has_role((select auth.uid()),'admin')));
CREATE INDEX scheduler_history_job ON public.scheduler_job_history(job_id,created_at DESC);
CREATE INDEX scheduler_history_owner ON public.scheduler_job_history(user_id);
CREATE TABLE public.scheduler_customer_consents (
 user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE, customer_id text NOT NULL, platform text NOT NULL,
 granted boolean NOT NULL DEFAULT false, evidence text NOT NULL CHECK(length(evidence) BETWEEN 3 AND 1000), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,customer_id,platform)
);
GRANT SELECT,INSERT,UPDATE ON public.scheduler_customer_consents TO authenticated;
GRANT ALL ON public.scheduler_customer_consents TO service_role;
ALTER TABLE public.scheduler_customer_consents ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduler_consent_read ON public.scheduler_customer_consents FOR SELECT TO authenticated USING ((select auth.uid())=user_id);
CREATE POLICY scheduler_consent_insert ON public.scheduler_customer_consents FOR INSERT TO authenticated WITH CHECK ((select auth.uid())=user_id);
CREATE POLICY scheduler_consent_update ON public.scheduler_customer_consents FOR UPDATE TO authenticated USING ((select auth.uid())=user_id) WITH CHECK ((select auth.uid())=user_id);
CREATE TRIGGER scheduler_consent_updated BEFORE UPDATE ON public.scheduler_customer_consents FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.scheduler_heartbeat (id text PRIMARY KEY, last_seen_at timestamptz NOT NULL DEFAULT now(), detail jsonb);
GRANT SELECT ON public.scheduler_heartbeat TO authenticated;
GRANT ALL ON public.scheduler_heartbeat TO service_role;
ALTER TABLE public.scheduler_heartbeat ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduler_heartbeat_admin ON public.scheduler_heartbeat FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE FUNCTION public.selliboo_scheduler_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 NEW.updated_at=now();
 IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.revision IS DISTINCT FROM OLD.revision THEN
 INSERT INTO public.scheduler_job_history(job_id,user_id,status,revision,detail) VALUES(NEW.id,NEW.user_id,NEW.status,NEW.revision,NEW.last_error);
 END IF; RETURN NEW; END $$;
CREATE TRIGGER scheduler_audit AFTER INSERT OR UPDATE ON public.scheduler_jobs FOR EACH ROW EXECUTE FUNCTION public.selliboo_scheduler_audit();
CREATE TRIGGER scheduler_updated BEFORE UPDATE ON public.scheduler_jobs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE FUNCTION public.selliboo_claim_scheduler_job(p_id uuid,p_revision integer) RETURNS SETOF public.scheduler_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 RETURN QUERY UPDATE public.scheduler_jobs SET status='processing',lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes',attempts=attempts+1 WHERE id=p_id AND revision=p_revision AND status='scheduled' AND run_at<=now() RETURNING *;
 END $$;
CREATE FUNCTION public.selliboo_edit_scheduler_job(p_id uuid,p_user uuid,p_revision integer,p_action text,p_run_at timestamptz DEFAULT NULL) RETURNS SETOF public.scheduler_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF p_action NOT IN ('edit','cancel','pause','resume','retry') THEN RAISE EXCEPTION 'INVALID_ACTION'; END IF;
 RETURN QUERY UPDATE public.scheduler_jobs SET status=CASE p_action WHEN 'cancel' THEN 'cancelled' WHEN 'pause' THEN 'paused' ELSE 'scheduled' END,
 run_at=coalesce(p_run_at,run_at),revision=revision+1,last_error=NULL
 WHERE id=p_id AND user_id=p_user AND revision=p_revision AND
 ((p_action IN ('edit','cancel','pause') AND status IN ('scheduled','paused','blocked','failed')) OR (p_action='resume' AND status='paused') OR (p_action='retry' AND status IN ('blocked','failed'))) RETURNING *;
 END $$;
CREATE FUNCTION public.selliboo_finish_scheduler_job(p_id uuid,p_lease uuid,p_status text,p_provider_id text,p_result jsonb,p_error text) RETURNS SETOF public.scheduler_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF p_status NOT IN ('succeeded','blocked','failed','unknown') THEN RAISE EXCEPTION 'INVALID_STATUS'; END IF;
 RETURN QUERY UPDATE public.scheduler_jobs SET status=p_status,provider_id=p_provider_id,result=p_result,last_error=p_error,lease_until=NULL WHERE id=p_id AND lease_token=p_lease AND status='processing' RETURNING *;
 END $$;
REVOKE ALL ON FUNCTION public.selliboo_scheduler_audit() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.selliboo_claim_scheduler_job(uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.selliboo_edit_scheduler_job(uuid,uuid,integer,text,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.selliboo_finish_scheduler_job(uuid,uuid,text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selliboo_claim_scheduler_job(uuid,integer), public.selliboo_edit_scheduler_job(uuid,uuid,integer,text,timestamptz),public.selliboo_finish_scheduler_job(uuid,uuid,text,text,jsonb,text) TO service_role;