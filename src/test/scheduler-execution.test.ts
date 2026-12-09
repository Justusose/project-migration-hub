import { beforeEach,describe,it,expect,vi } from 'vitest';
const state=vi.hoisted(()=>({status:'scheduled',canPublish:true,calls:vi.fn(),finished:vi.fn(),job:{id:'00000000-0000-4000-8000-0000000000bb',user_id:'00000000-0000-4000-8000-0000000000aa',kind:'post',source_id:'draft-1',platform:'facebook',run_at:'2026-12-09T12:00:00Z',timezone:'Africa/Lagos',revision:1,status:'scheduled',lease_token:'00000000-0000-4000-8000-0000000000cc',payload:{}}}));
vi.mock('../server/scheduler-store.server',()=>({
 claimJob:vi.fn(async()=>{if(state.status!=='scheduled')return null;state.status='processing';return state.job;}),
 finishJob:vi.fn(async(_job,status,result,id,error)=>{state.status=status;state.finished(status,result,id,error);}),
 checked:(value:{data:unknown})=>value.data,
 schedulerDb:()=>({from:(table:string)=>table==='workspace_controls'?{select:()=>({eq:()=>({maybeSingle:async()=>({data:{status:'active'},error:null})})})}:{upsert:async()=>({data:null,error:null})}}),
}));
vi.mock('../server/enterprise-store.server',()=>({getPlatformGlobalSettings:async()=>({maintenanceMode:false,pauseSocialPublishing:false})}));
vi.mock('../server/storefront-store.server',()=>({getTenantChannels:async()=>({facebook:{accessToken:'test-token'}}),getTenantSocialContentWorkspace:async()=>({posts:[{id:'draft-1',caption:'Available today',mediaType:'text',targets:['facebook'],channelResults:{}}]}),updateTenantSocialContentWorkspace:async()=>null}));
vi.mock('../server/social-content.server',()=>({buildConnectedSocialAccounts:()=>[{platform:'facebook',accountId:'owned-page',connected:true,canPublishLive:state.canPublish}],resolveSafeExternalMediaUrls:()=>({ok:true,urls:[]}),publishAcrossTargets:state.calls}));
vi.mock('../server/customers-followups.server',()=>({hydrateCustomersForUser:vi.fn()}));
vi.mock('../server/merchant-whatsapp.server',()=>({resolveAuthorizedMerchantWhatsAppCredentials:vi.fn()}));
vi.mock('../server/instagram-adapters.server',()=>({createInstagramAdapter:vi.fn(),sendFacebookPageMessengerMessage:vi.fn()}));
import { runSchedulerJob } from '../server/scheduler-execution.server';
beforeEach(()=>{state.status='scheduled';state.canPublish=true;state.calls.mockReset();state.finished.mockReset();state.calls.mockResolvedValue({facebook:{platform:'facebook',status:'published',remotePostId:'provider-post-1'}});vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"id":"owned-page"}',{status:200})));});
describe('scheduler execution worker',()=>{
 it('duplicate invocations publish one post and retain its provider identifier',async()=>{await Promise.all([runSchedulerJob(state.job.id,1),runSchedulerJob(state.job.id,1)]);expect(state.calls).toHaveBeenCalledTimes(1);expect(state.finished).toHaveBeenCalledWith('succeeded',expect.any(Object),'provider-post-1',null);});
 it('a lost provider reply never triggers automatic resubmission',async()=>{state.calls.mockRejectedValue(new Error('network timeout'));await runSchedulerJob(state.job.id,1);await runSchedulerJob(state.job.id,1);expect(state.calls).toHaveBeenCalledTimes(1);expect(state.status).toBe('unknown');});
 it('rechecks publishing permission immediately before submitting',async()=>{state.canPublish=false;await runSchedulerJob(state.job.id,1);expect(state.calls).not.toHaveBeenCalled();expect(state.status).toBe('blocked');});
 it('a revoked live asset blocks publishing before submission',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:403})));await runSchedulerJob(state.job.id,1);expect(state.calls).not.toHaveBeenCalled();expect(state.status).toBe('blocked');});
});
