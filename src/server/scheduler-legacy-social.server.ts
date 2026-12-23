import { z } from 'zod';
import type { SchedulerJob } from '../lib/scheduler';
import { SocialContentItemSchema, TikTokPostOptionsSchema } from '../lib/social-content';
import { resolveSafeExternalMediaUrls } from './social-content.server';
import { getTenantSocialContentWorkspace, updateTenantSocialContentWorkspace } from './storefront-store.server';
import { listIncomingPageMentions, isAppFeatureApproved } from './meta-platform.server';
import { extractPageMentionIds } from '../lib/meta-capabilities';
import { checked,schedulerDb } from './scheduler-store.server';
const schema=z.object({
 caption:z.string().trim().max(2200),
 mediaType:z.enum(['text','image','video']),
 mediaUrl:z.string().max(1500).optional(),
 mediaUrls:z.array(z.string().max(1500)).max(10).optional(),
 targets:z.array(z.enum(['facebook','instagram','tiktok'])).min(1).max(3),
 scheduledFor:z.string().datetime({offset:true}),
 timezone:z.string().min(1).max(80).refine(value=>{try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}},'Choose a valid timezone'),
 tiktokOptions:TikTokPostOptionsSchema.optional(),
});
function legacyView(job:SchedulerJob,caption='',mediaType='text',mediaUrls:string[]=[]) {
 return {id:job.id,userId:job.user_id,postId:job.source_id,caption,mediaType,mediaUrls,targets:[job.platform],mentionPageIds:[],scheduledFor:job.run_at,timezone:job.timezone,status:job.status==='succeeded'?'published':['blocked','unknown','paused'].includes(job.status)?'failed':job.status,attemptCount:job.attempts,idempotencyKey:job.id,lastError:job.last_error,channelResults:job.result?{[job.platform]:job.result}:{},createdAt:job.created_at,updatedAt:job.created_at};
}
export async function handlePersistentSocialSchedule(request:Request,userId:string) {
 const path=new URL(request.url).pathname; const db=schedulerDb();
 try {
  if(path==='/api/meta/scheduled-posts' && request.method==='GET') {
   const [rows,workspace,mentions]=await Promise.all([db.from('scheduler_jobs').select('*').eq('user_id',userId).eq('kind','post').order('run_at'),getTenantSocialContentWorkspace(userId),listIncomingPageMentions(userId)]);
   const jobs=checked(rows) as SchedulerJob[];
   return Response.json({scheduledPosts:jobs.map(j=>{const post=workspace.posts.find(p=>p.id===j.source_id);return legacyView(j,post?.caption,post?.mediaType,post?.mediaUrls);}),incomingMentions:mentions,pageMentionsApproved:isAppFeatureApproved('pageMentions')});
  }
  if(path==='/api/meta/scheduled-posts' && request.method==='POST') {
   const data=schema.parse(await request.json());
   if(Date.parse(data.scheduledFor)<=Date.now()) return Response.json({error:'Choose a future execution time'},{status:400});
   if(extractPageMentionIds(data.caption).length && !isAppFeatureApproved('pageMentions')) return Response.json({error:'Page mentions are not approved for this application'},{status:403});
   const safe=resolveSafeExternalMediaUrls({mediaUrl:data.mediaUrl,mediaUrls:data.mediaUrls,requestUrl:request.url});
   if(!safe.ok) return Response.json({error:safe.error},{status:400});
   if(!data.caption && !safe.urls.length) return Response.json({error:'Add a caption or media'},{status:400});
   const uniqueTargets=[...new Set(data.targets)];
   if(uniqueTargets.includes('instagram') && (data.mediaType==='text' || !safe.urls.length)) return Response.json({error:'Instagram requires a photo or video'},{status:400});
   if(uniqueTargets.includes('tiktok') && (data.mediaType==='text' || !safe.urls.length)) return Response.json({error:'TikTok requires a photo or video'},{status:400});
   const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([userId,data.caption,data.mediaType,safe.urls,[...uniqueTargets].sort(),data.scheduledFor])));
   const sourceId='scheduled_'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('').slice(0,32);
   const now=new Date().toISOString();
   const post=SocialContentItemSchema.parse({id:sourceId,userId,caption:data.caption,mediaType:data.mediaType,mediaUrls:safe.urls,targets:uniqueTargets,...(data.tiktokOptions?{tiktokOptions:data.tiktokOptions}:{}),createdAt:now,updatedAt:now});
   await updateTenantSocialContentWorkspace(userId,ws=>ws.posts.some(p=>p.id===sourceId)?ws:{...ws,posts:[post,...ws.posts],updatedAt:now});
   checked(await db.from('scheduler_jobs').upsert(uniqueTargets.map(platform=>({user_id:userId,kind:'post',source_id:sourceId,platform,run_at:data.scheduledFor,timezone:data.timezone})),{onConflict:'user_id,kind,source_id,platform',ignoreDuplicates:true}));
   const jobs=checked(await db.from('scheduler_jobs').select('*').eq('user_id',userId).eq('source_id',sourceId).eq('kind','post')) as SchedulerJob[];
   const first=jobs[0];if(!first)throw new Error('Job not saved');
   const views=jobs.map(j=>legacyView(j,data.caption,data.mediaType,safe.urls));
   return Response.json({scheduledPost:views[0],scheduledPosts:views,scheduledCount:views.length},{status:201});
  }
  const match=/^\/api\/meta\/scheduled-posts\/([0-9a-f-]{36})$/.exec(path);
  if(match?.[1] && request.method==='DELETE') {
   const job=checked(await db.from('scheduler_jobs').select('*').eq('user_id',userId).eq('id',match[1]).maybeSingle()) as SchedulerJob|null;
   if(!job)return Response.json({error:'Job not found'},{status:404});
   const rows=checked(await db.rpc('selliboo_edit_scheduler_job',{p_id:job.id,p_user:userId,p_revision:job.revision,p_action:'cancel'})) as SchedulerJob[];
   if(!rows.length)return Response.json({error:'Job cannot be cancelled after execution starts'},{status:409});
   return Response.json({ok:true});
  }
  return Response.json({error:'Use Scheduler to manage this job'},{status:410});
 }catch(error){console.error('[scheduler] social scheduling failed',error);return Response.json({error:error instanceof z.ZodError?error.issues[0]?.message:'Social scheduling temporarily unavailable'},{status:error instanceof z.ZodError?400:503});}
}
