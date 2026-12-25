import { z } from 'zod';
import { ScheduleJobSchema, type SchedulerJob } from '../lib/scheduler';
import { checked, schedulerDb } from './scheduler-store.server';
import { evaluateRunnerHealth } from './domains/scheduler/service';
import { getTenantChannels, getTenantFollowUpsWorkspace, getTenantSocialContentWorkspace } from './storefront-store.server';
import { buildConnectedSocialAccounts } from './social-content.server';
import { getActiveStaffRecord, readTokenAssurance } from './platform-staff.server';
import { hasPermission, requiredPermissionFor } from '../lib/admin-permissions';

type Deps = { verifyUser:(request:Request)=>Promise<{id:string}|null>; verifyRawUser:(request:Request)=>Promise<{id:string}|null> };
const editSchema=z.object({revision:z.number().int().positive(),action:z.enum(['edit','cancel','pause','resume','retry']),runAt:z.string().datetime({offset:true}).optional()});
export async function handleSchedulerRoute(request:Request,deps:Deps):Promise<Response|null> {
 const url=new URL(request.url); const admin=url.pathname.startsWith('/api/admin/scheduler');
 if (!admin && !url.pathname.startsWith('/api/scheduler')) return null;
 const user=await (admin?deps.verifyRawUser:deps.verifyUser)(request);
 if(!user) return Response.json({error:'Authentication required'},{status:401});
 const db=schedulerDb();
 if(admin) {
   // Staff directory is authoritative; MFA required; any lookup failure denies access.
   let staff;
   try { staff=await getActiveStaffRecord(user.id); } catch { return Response.json({error:'Administrative authorization could not be verified.',code:'ADMIN_AUTHZ_UNAVAILABLE'},{status:503}); }
   if(!staff) return Response.json({error:'Platform staff access required'},{status:403});
   if(readTokenAssurance(request).aal!=='aal2') return Response.json({error:'Two-step verification is required for staff access.',code:'MFA_REQUIRED'},{status:403});
   if(!hasPermission(staff.role, requiredPermissionFor(request.method,url.pathname))) return Response.json({error:'Your staff role does not allow this action.',code:'PERMISSION_DENIED'},{status:403});
 }
 try {
  if(url.pathname==='/api/scheduler/options' && request.method==='GET') {
   const [posts,followups,channels]=await Promise.all([getTenantSocialContentWorkspace(user.id),getTenantFollowUpsWorkspace(user.id),getTenantChannels(user.id)]);
   return Response.json({posts:posts.posts.filter(p=>p.status!=='published').map(p=>({id:p.id,label:p.caption || 'Media post',targets:p.targets})),drafts:followups.drafts.filter(d=>d.status!=='sent' && d.status!=='dismissed').map(d=>({id:d.id,label:d.customerName,channel:d.channel.toLowerCase(),customerId:d.customerId})),accounts:buildConnectedSocialAccounts(channels).map(a=>({platform:a.platform,connected:a.connected,accountName:a.accountName}))});
  }
  if((url.pathname==='/api/scheduler' || url.pathname==='/api/admin/scheduler') && request.method==='GET') {
   let query=db.from('scheduler_jobs').select('*').order('created_at',{ascending:false}).limit(100);
   if(!admin) query=query.eq('user_id',user.id);
   const jobs=checked(await query);
   const heartbeat=checked(await db.from('scheduler_heartbeat').select('*')) as Array<{id:string;last_seen_at:string;detail?:Record<string,unknown>|null}>;
   const runnerHb=heartbeat.find(h=>h.id==='runner');
   const runnerHealth=evaluateRunnerHealth(runnerHb?.last_seen_at);
   const safeHeartbeat=admin?heartbeat.map(h=>{const d=h.detail && typeof h.detail==='object'?{...h.detail}:{};delete d['history'];return {id:h.id,last_seen_at:h.last_seen_at,detail:d};}):[];
   return Response.json({jobs,heartbeat:safeHeartbeat,connected:runnerHealth.status==='healthy',runnerStatus:runnerHealth.status,lastRunAt:runnerHealth.lastRunAt,runnerAgeSeconds:runnerHealth.ageSeconds,healthyThresholdSeconds:runnerHealth.healthyThresholdSeconds},{headers:{'Cache-Control':'no-store'}});
  }
  if(url.pathname==='/api/scheduler' && request.method==='POST') {
   const input=ScheduleJobSchema.parse(await request.json());
   if(Date.parse(input.runAt)<=Date.now()) return Response.json({error:'Choose a future execution time'},{status:400});
   if(input.kind==='post' || input.kind==='sync') {
    if(input.platform!=='facebook' && input.platform!=='instagram' && input.platform!=='tiktok') return Response.json({error:'Automatic publishing supports Facebook, Instagram, and TikTok'},{status:400});
    const selectedPlatform=input.platform;
    const posts=await getTenantSocialContentWorkspace(user.id);
    if(input.kind==='post' && !posts.posts.some(p=>p.id===input.sourceId && p.targets.includes(selectedPlatform))) return Response.json({error:'Choose your own draft and one of its selected channels'},{status:404});
   } else {
    const drafts=await getTenantFollowUpsWorkspace(user.id);
    if(!drafts.drafts.some(d=>d.id===input.sourceId && d.customerId && d.channel.toLowerCase()===input.platform && d.status!=='sent' && d.status!=='dismissed')) return Response.json({error:'Choose an eligible customer draft'},{status:404});
    if(input.kind==='template_notification' && (input.platform!=='whatsapp' || !input.templateName)) return Response.json({error:'Choose a WhatsApp template name'},{status:400});
   }
   const result=await db.from('scheduler_jobs').insert({user_id:user.id,kind:input.kind,source_id:input.sourceId,platform:input.platform,run_at:new Date(input.runAt).toISOString(),timezone:input.timezone,payload:{...(input.templateName?{templateName:input.templateName}:{}),...(input.templateLanguage?{templateLanguage:input.templateLanguage}:{})}}).select('*').single();
   if(result.error?.code==='23505') return Response.json({error:'This item already has a job on this channel; edit or resume that job'},{status:409});
   const job=checked(result) as SchedulerJob;
   return Response.json({job,dispatchError:null},{status:201});
  }
  const match=/^\/api\/(?:admin\/)?scheduler\/([0-9a-f-]{36})(?:\/(history|reconcile))?$/.exec(url.pathname);
  if(match?.[1]) {
   let query=db.from('scheduler_jobs').select('*').eq('id',match[1]); if(!admin) query=query.eq('user_id',user.id);
   const job=checked(await query.maybeSingle()) as SchedulerJob|null;
   if(!job) return Response.json({error:'Job not found'},{status:404});
   if(match[2]==='history' && request.method==='GET') return Response.json({history:checked(await db.from('scheduler_job_history').select('status,revision,detail,created_at').eq('job_id',job.id).order('created_at',{ascending:false}).limit(100))});
   if(match[2]==='reconcile' && request.method==='POST') {
    if(job.kind!=='post' || !job.provider_id) return Response.json({error:'No provider identifier was returned. Resubmission is blocked to prevent duplicates; inspect the provider account first.'},{status:409});
    const channels=await getTenantChannels(job.user_id);
    if(job.platform==='tiktok') {
     const tt=channels?.tiktokBusiness ?? channels?.tiktok;
     if(!tt?.connected || !tt.accessToken || !tt.openId) return Response.json({error:'Reconnect your TikTok Business account before reconciliation'},{status:409});
     const videoUrl=new URL('https://business-api.tiktok.com/open_api/v1.3/business/video/list/');
     videoUrl.searchParams.set('business_id',tt.openId);
     videoUrl.searchParams.set('fields',JSON.stringify(['item_id','share_url','create_time']));
     videoUrl.searchParams.set('max_count','20');
     const response=await fetch(videoUrl.toString(),{headers:{'Access-Token':tt.accessToken}});
     if(!response.ok) return Response.json({error:'TikTok result could not be verified right now'},{status:502});
     const data=await response.json() as {code?:number;data?:{videos?:Array<{item_id?:string|number;video_id?:string|number;id?:string|number}>}};
     if(typeof data.code==='number' && data.code!==0) return Response.json({error:'TikTok returned an error while checking published posts'},{status:502});
     const targetId=job.provider_id.trim();
     const found=(data.data?.videos??[]).some(v=>String(v.item_id??v.video_id??v.id??'').trim()===targetId);
     return Response.json({verified:found,providerId:job.provider_id});
    }
    const account=buildConnectedSocialAccounts(channels).find(a=>a.platform===job.platform);
    const token=job.platform==='facebook'?channels?.facebook?.accessToken:channels?.instagram?.accessToken;
    if(!account?.connected || !token) return Response.json({error:'Reconnect the account before reconciliation'},{status:409});
    const graph=job.platform==='instagram' && channels?.instagram?.authProvider==='instagram_login'?'https://graph.instagram.com':'https://graph.facebook.com';
    const response=await fetch(`${graph}/v21.0/${encodeURIComponent(account.accountId)}/${job.platform==='facebook'?'posts':'media'}?fields=id&limit=100`,{headers:{Authorization:`Bearer ${token}`}});
    if(!response.ok) return Response.json({error:'Provider result could not be verified'},{status:502});
    const data=await response.json() as {data?:Array<{id:string}>};
    const found=data.data?.some(p=>p.id===job.provider_id) ?? false;
    return Response.json({verified:found,providerId:job.provider_id});
   }
   if(!match[2] && request.method==='PATCH') {
    const input=editSchema.parse(await request.json());
    if(input.runAt && Date.parse(input.runAt)<=Date.now()) return Response.json({error:'Choose a future execution time'},{status:400});
    const rows=checked(await db.rpc('selliboo_edit_scheduler_job',{p_id:job.id,p_user:job.user_id,p_revision:input.revision,p_action:input.action,...(input.runAt?{p_run_at:input.runAt}:{})})) as SchedulerJob[];
    const updated=rows[0];
    if(!updated) return Response.json({error:'Job changed or execution already started. Refresh before editing.'},{status:409});
    return Response.json({job:updated,dispatchError:null});
   }
  }
  if(url.pathname==='/api/scheduler/consent' && request.method==='POST') {
   const data=z.object({customerId:z.string().min(1).max(140),platform:z.enum(['whatsapp','facebook','instagram']),granted:z.boolean(),evidence:z.string().trim().min(3).max(1000)}).parse(await request.json());
   const customer=checked(await db.from('customers').select('id').eq('user_id',user.id).eq('id',data.customerId).maybeSingle());
   if(!customer) return Response.json({error:'Saved customer not found'},{status:404});
   checked(await db.from('scheduler_customer_consents').upsert({user_id:user.id,customer_id:data.customerId,platform:data.platform,granted:data.granted,evidence:data.evidence}));
   return Response.json({ok:true});
  }
  return Response.json({error:'Method or scheduler path not supported'},{status:405});
 } catch(error) {
  if(error instanceof z.ZodError) return Response.json({error:error.issues[0]?.message || 'Invalid request'},{status:400});
  console.error('[scheduler] request failed',error);
  return Response.json({error:'Scheduling service temporarily unavailable'},{status:503});
 }
}
