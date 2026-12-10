import { FollowUpDraftItemSchema } from '../lib/customers-followups';
import type { SchedulerJob } from '../lib/scheduler';
import { checked,schedulerDb,wakeSchedulerJob } from './scheduler-store.server';
import { getTenantSettingsWorkspace } from './storefront-store.server';
import { getPgAdminClient,isStrictPostgresRequired } from './postgres-db.server';

// Unit tests without a database have no scheduler jobs; production always fails closed.
const noSchedulerStore=()=>!isStrictPostgresRequired() && !getPgAdminClient();

export async function guardScheduledSource(request:Request,userId:string):Promise<Response|null> {
 const path=new URL(request.url).pathname;
 const post=/^\/api\/social-content\/([^/]+)$/.exec(path);
 const follow=/^\/api\/follow-ups\/drafts\/([^/]+)(?:\/send)?$/.exec(path);
 if(!post && !follow && path!=='/api/follow-ups/drafts/bulk-send') return null;
 if(request.method==='GET' || noSchedulerStore()) return null;
 const jobs=checked(await schedulerDb().from('scheduler_jobs').select('source_id,status').eq('user_id',userId).neq('status','cancelled'));
 let ids:string[]=[]; let sending=false;
 if(post?.[1]) {
  ids=[decodeURIComponent(post[1])];
  if(request.method==='PUT') {const body=await request.clone().json().catch(()=>({}));sending=body.publishNow===true;}
 } else if(follow?.[1] && follow[1]!=='bulk-send') {ids=[decodeURIComponent(follow[1])];sending=path.endsWith('/send');}
 else {const body=await request.clone().json().catch(()=>({}));ids=Array.isArray(body.draftIds)?body.draftIds.filter((v:unknown):v is string=>typeof v==='string'):[];sending=true;}
 const locked=(jobs ?? []).some(job=>ids.includes(job.source_id) && (sending || ['processing','unknown','succeeded'].includes(job.status)));
 if(locked) return Response.json({error:'This item is managed by Scheduler. Cancel its pending job before manual sending; executing or uncertain jobs cannot be resent.'},{status:409});
 return null;
}

export async function syncFollowupSchedule(request:Request,response:Response,userId:string):Promise<Response> {
 const path=new URL(request.url).pathname;
 if(noSchedulerStore()) return response;
 if(!response.ok || !/^\/api\/follow-ups\/drafts(?:\/[^/]+)?$/.test(path)) return response;
 const db=schedulerDb();
 if(request.method==='DELETE') {
  const id=decodeURIComponent(path.split('/').at(-1) || '');
  const jobs=checked(await db.from('scheduler_jobs').select('*').eq('user_id',userId).eq('source_id',id)) as SchedulerJob[];
  for(const job of jobs) checked(await db.rpc('selliboo_edit_scheduler_job',{p_id:job.id,p_user:userId,p_revision:job.revision,p_action:'cancel'}));
  return response;
 }
 if(!['POST','PUT'].includes(request.method)) return response;
 const body=await response.clone().json() as {draft?:unknown};
 const parsed=FollowUpDraftItemSchema.safeParse(body.draft);
 if(!parsed.success) return response;
 const draft=parsed.data;
 const jobs=checked(await db.from('scheduler_jobs').select('*').eq('user_id',userId).eq('source_id',draft.id)) as SchedulerJob[];
 if(draft.status!=='scheduled' || !draft.scheduledFor) {
  for(const job of jobs) checked(await db.rpc('selliboo_edit_scheduler_job',{p_id:job.id,p_user:userId,p_revision:job.revision,p_action:'cancel'}));
  return response;
 }
 const platform=draft.channel.toLowerCase();
 if(!['facebook','instagram','whatsapp'].includes(platform)) return response;
 const settings=await getTenantSettingsWorkspace(userId);
 let next:SchedulerJob|undefined;
 const job=jobs.find(j=>j.platform===platform);
 if(job && job.status==='scheduled') {
  if(Date.parse(job.run_at)===Date.parse(draft.scheduledFor)) return response;
  const rows=checked(await db.rpc('selliboo_edit_scheduler_job',{p_id:job.id,p_user:userId,p_revision:job.revision,p_action:'edit',p_run_at:draft.scheduledFor})) as SchedulerJob[];
  next=rows[0];
 } else if(!job) {
  next=checked(await db.from('scheduler_jobs').insert({user_id:userId,kind:'follow_up',source_id:draft.id,platform,run_at:draft.scheduledFor,timezone:settings.region.timezone}).select('*').single()) as SchedulerJob;
 }
 if(next) {try{await wakeSchedulerJob(next);}catch(error){console.error('[scheduler] follow-up dispatch failed',error);}}
 return response;
}
