import { createClient } from '@supabase/supabase-js';
import type { Database } from '../integrations/supabase/types';
import { communicationEligibility, type SchedulerJob } from '../lib/scheduler';
import { SocialChannelTargetResultSchema } from '../lib/social-content';
import { isWithinQuietHours } from '../lib/customers-followups';
import { checkMetaCapabilityAccess } from '../lib/meta-permissions';
import { getPlatformGlobalSettings } from './enterprise-store.server';
import { getPgAdminConfig } from './postgres-db.server';
import { getTenantChannels, getTenantSocialContentWorkspace, updateTenantSocialContentWorkspace, getTenantFollowUpsWorkspace, updateTenantFollowUpsWorkspace, resolveTenantExternalContact, getConnectedChannelAssetId } from './storefront-store.server';
import { buildConnectedSocialAccounts, publishAcrossTargets, resolveSafeExternalMediaUrls, handleSocialContentRoute } from './social-content.server';
import { hydrateCustomersForUser } from './customers-followups.server';
import { createInstagramAdapter, sendFacebookPageMessengerMessage } from './instagram-adapters.server';
import { resolveAuthorizedMerchantWhatsAppCredentials } from './merchant-whatsapp.server';
import { claimJob, finishJob, schedulerDb, checked } from './scheduler-store.server';
import { enforceWhatsApp24hWindowForText, sendMerchantWhatsAppTemplate } from './whatsapp-templates.server';

type Outcome = { status:'succeeded'|'blocked'|'unknown'; result:Record<string,unknown>; id?:string; error?:string };
const blocked = (error:string):Outcome => ({status:'blocked',result:{},error});
const unknown = (error:string):Outcome => ({status:'unknown',result:{},error});

async function execute(job: SchedulerJob): Promise<Outcome> {
  const db = schedulerDb();
  const control = checked(await db.from('workspace_controls').select('status').eq('user_id',job.user_id).maybeSingle());
  if (control?.status === 'suspended') return blocked('Workspace is suspended');
  const global = await getPlatformGlobalSettings();
  if (global.maintenanceMode) return blocked('Platform maintenance is active');
  const channels = await getTenantChannels(job.user_id);
  if (job.kind === 'post' || job.kind === 'sync') {
    if (global.pauseSocialPublishing && job.kind === 'post') return blocked('Social publishing is paused by platform administration');
    if (job.platform !== 'facebook' && job.platform !== 'instagram' && job.platform !== 'tiktok') return blocked('Automatic publishing and synchronization currently support Facebook, Instagram, and TikTok');
    const account = buildConnectedSocialAccounts(channels).find(a=>a.platform===job.platform);
    if (!account?.connected || !(job.kind === 'sync' ? account.canSyncPosts : account.canPublishLive)) return blocked('Reconnect the selected account and grant the required permissions');
    if (job.platform !== 'tiktok') {
      const token = job.platform === 'facebook' ? channels?.facebook?.accessToken : channels?.instagram?.accessToken;
      const graph = job.platform === 'instagram' && channels?.instagram?.authProvider === 'instagram_login' ? 'https://graph.instagram.com' : 'https://graph.facebook.com';
      const assetRead = await fetch(`${graph}/v21.0/${encodeURIComponent(account.accountId)}?fields=id`,{headers:{Authorization:`Bearer ${token}`}});
      if (!assetRead.ok) return blocked('Connected asset or access token is no longer valid');
    }
    if (job.kind === 'sync') {
      const response = await handleSocialContentRoute(new Request('https://selliboo.com.ng/api/social-content?sync=1'), {verifySupabaseUser:async()=>({id:job.user_id}),getUserScopedSupabaseClient:()=>null,jsonResponse:(body,status=200)=>Response.json(body,{status})});
      return response?.ok ? {status:'succeeded',result:{synced:true}} : blocked('Account synchronization failed');
    }
    const workspace = await getTenantSocialContentWorkspace(job.user_id);
    const post = workspace.posts.find(p=>p.id===job.source_id);
    if (!post) return blocked('Scheduled draft no longer exists');
    const prior = post.channelResults[job.platform];
    if (prior?.status === 'published' && prior.remotePostId) return {status:'succeeded',id:prior.remotePostId,result:prior};
    if (!post.targets.includes(job.platform)) return blocked('This channel was removed from the draft');
    const media = resolveSafeExternalMediaUrls({mediaUrls:post.mediaUrls ?? (post.mediaUrl?[post.mediaUrl]:[]),requestUrl:process.env['APP_URL'] || 'https://selliboo.com.ng'});
    if (!media.ok) return blocked(media.error);
    if (job.platform==='instagram' && (post.mediaType==='text' || !media.urls.length)) return blocked('Instagram requires a photo or video');
    if (job.platform==='tiktok' && (post.mediaType==='text' || !media.urls.length)) return blocked('TikTok requires a photo or video');
    const results = await publishAcrossTargets({userId:job.user_id,channels,targets:[job.platform],caption:post.caption,mediaType:post.mediaType,...(media.urls[0]?{resolvedMediaUrl:media.urls[0]}:{}),resolvedMediaUrls:media.urls,...(post.tiktokOptions?{tiktokOptions:post.tiktokOptions}:{})});
    const result = results[job.platform];
    if (result?.status === 'published' && result.remotePostId) return {status:'succeeded',id:result.remotePostId,result};
    // Adapters may swallow a network exception. Never infer rejection and resubmit.
    return {status:'unknown',result:result ?? {},error:result?.error || 'Provider response is uncertain; reconcile before any further publishing'};
  }
  const cfg = getPgAdminConfig();
  if (!cfg) return blocked('Database credentials unavailable');
  const tenantDb = createClient<Database>(cfg.url,cfg.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const workspace = await getTenantFollowUpsWorkspace(job.user_id);
  const draft = workspace.drafts.find(d=>d.id===job.source_id);
  if (!draft || !draft.customerId) return blocked('Select a follow-up draft with a saved customer');
  if (draft.status==='sent') return {status:'succeeded',result:{alreadySent:true}};
  if (draft.status==='dismissed' || draft.status==='skipped_opt_out') return blocked('Follow-up was dismissed or opted out');
  const customerData = await hydrateCustomersForUser({userId:job.user_id,db:tenantDb});
  const customer = customerData.customers.find(c=>c.id===draft.customerId);
  if (!customer) return blocked('Customer no longer exists');
  const consent = checked(await db.from('scheduler_customer_consents').select('granted').eq('user_id',job.user_id).eq('customer_id',customer.id).eq('platform',job.platform).maybeSingle());
  if (draft.channel.toLowerCase()!==job.platform) return blocked('Selected channel does not match the follow-up draft');
  const resolution = await resolveTenantExternalContact({userId:job.user_id,channelOrProvider:job.platform,assetId:draft.assetId || getConnectedChannelAssetId(channels,job.platform),customerIdentityId:draft.customerIdentityId,conversationId:draft.conversationId,explicitRecipientId:draft.externalCustomerId,customerName:draft.customerName});
  const conversationId = draft.conversationId || (resolution.status==='resolved' ? resolution.identity?.conversationId : undefined);
  const lastInbound = customerData.messages.filter(m=>m.conversation_id===conversationId && m.sender==='customer').sort((a,b)=>b.created_at.localeCompare(a.created_at))[0]?.created_at ?? null;
  const eligibility = communicationEligibility({consent:consent?.granted===true,optedOut:customer.optedOut,lastInboundAt:lastInbound,now:Date.now(),template:job.kind==='template_notification' && job.platform==='whatsapp'});
  if (eligibility) return blocked(eligibility);
  if (isWithinQuietHours(new Date(),workspace.policy.quietHoursStart,workspace.policy.quietHoursEnd,job.timezone)) return blocked('Customer communications are paused during merchant quiet hours; reschedule outside quiet hours');
  if (workspace.drafts.some(d=>d.id!==draft.id && d.customerId===customer.id && d.status==='sent' && d.sentAt && Date.parse(d.sentAt)>Date.now()-workspace.policy.globalCooldownDays*86400000)) return blocked('Customer frequency cap reached');
  let text = draft.message;
  if (workspace.policy.appendOptOutFooter && draft.category!=='unpaid_nudge' && !/reply\s+stop/i.test(text)) text += '\n\nReply STOP to opt out.';
  if (draft.attachPaystackLink && !draft.paymentUrl) return blocked('Create and attach the verified payment link before scheduling');
  if (draft.paymentUrl) text += `\n\n${draft.paymentUrl}`;
  if (job.platform==='whatsapp') {
    const recipient = customer.phone.replace(/\D/g,'');
    if (!recipient) return blocked('Customer phone number is missing');
    if (job.kind==='template_notification') {
      const name = job.payload.templateName || draft.templateName;
      const language = job.payload.templateLanguage || draft.templateLanguage;
      if (!name) return blocked('Select an approved WhatsApp template');
      const tplRes = await sendMerchantWhatsAppTemplate(job.user_id, {
        templateId: draft.templateId,
        templateName: name,
        language,
        recipientPhone: customer.phone,
        customerName: customer.name,
        customerId: customer.id,
        customerIdentityId: draft.customerIdentityId,
        conversationId,
        orderNumber: draft.orderNumber,
        followUpId: draft.id,
        variables: job.payload.templateVariables ?? draft.templateVariables,
        contextSource: 'scheduler',
        contextPurpose: draft.category === 'unpaid_nudge' ? 'payment_nudge' : 'follow_up',
        idempotencyKey: `sched:${job.id}:${job.revision}`,
        db: tenantDb,
      });
      if (tplRes.ok) {
        return {
          status: 'succeeded',
          ...(tplRes.wabaMessageId ? { id: tplRes.wabaMessageId } : {}),
          result: { accepted: true, dispatchId: tplRes.dispatch?.id },
        };
      }
      if (tplRes.httpStatus < 500 || tplRes.code === 'WHATSAPP_DUPLICATE_NOTIFICATION') {
        return blocked(tplRes.error || 'WhatsApp template dispatch blocked');
      }
      return unknown(tplRes.error || 'WhatsApp did not return a confirmed message identifier');
    }

    const credentials = await resolveAuthorizedMerchantWhatsAppCredentials(job.user_id);
    if (!credentials.ok) return blocked(credentials.error);
    const windowCheck = await enforceWhatsApp24hWindowForText({
      userId: job.user_id,
      db: tenantDb,
      conversationId,
      customerPhone: customer.phone,
      customerName: customer.name,
    });
    if (!windowCheck.ok) return blocked(windowCheck.error);

    const c = credentials.credentials;
    const response = await fetch(`https://graph.facebook.com/v21.0/${c.phoneNumberId}/messages`,{method:'POST',headers:{Authorization:`Bearer ${c.accessToken}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:recipient,type:'text',text:{body:text}})});
    const data = await response.json() as {messages?:Array<{id:string}>};
    const id = data.messages?.[0]?.id;
    return response.ok && id ? {status:'succeeded',id,result:{accepted:true}} : unknown('WhatsApp did not return a confirmed message identifier');
  }
  if (job.platform!=='facebook' && job.platform!=='instagram') return blocked('Automatic TikTok messages are not supported');
  if (resolution.status!=='resolved') return blocked('Customer channel identity could not be resolved unambiguously');
  const gate = checkMetaCapabilityAccess({snapshot:job.platform==='facebook'?channels?.facebook?.capabilitiesSnapshot:channels?.instagram?.capabilitiesSnapshot,channel:job.platform,capability:job.platform==='facebook'?'fb_messaging':channels?.instagram?.authProvider==='instagram_login'?'ig_direct_messaging':'ig_fb_messaging'});
  if (!gate.allowed) return blocked('Messaging permission needs reconnection');
  const result = job.platform==='instagram' && channels?.instagram ? await createInstagramAdapter(channels.instagram).sendDirectMessage({recipientId:resolution.recipientId,text}) : await sendFacebookPageMessengerMessage({pageId:channels?.facebook?.pageId || '',pageAccessToken:channels?.facebook?.accessToken || '',recipientId:resolution.recipientId,text});
  return result.ok && result.messageId ? {status:'succeeded',id:result.messageId,result:{accepted:true}} : unknown('Provider did not return a confirmed message identifier');
}

export async function runSchedulerJob(id:string,revision:number) {
  const job = await claimJob(id,revision);
  if (!job) return {status:'not_claimed'};
  let outcome:Outcome;
  try { outcome = await execute(job); } catch (error) { console.error('[scheduler] execution error',error); outcome = unknown('Execution interrupted; reconcile provider result before resubmitting'); }
  // Commit provider evidence before secondary UI writes. A later crash cannot republish.
  await finishJob(job,outcome.status,outcome.result,outcome.id ?? null,outcome.error ?? null);
  if (outcome.status==='succeeded') {
    try {
      if (job.kind==='post') {
        const parsed = SocialChannelTargetResultSchema.safeParse(outcome.result);
        if (parsed.success) await updateTenantSocialContentWorkspace(job.user_id,ws=>({...ws,posts:ws.posts.map(p=>p.id===job.source_id?{...p,channelResults:{...p.channelResults,[job.platform]:parsed.data},status:p.targets.every(t=>t===job.platform || p.channelResults[t]?.status==='published')?'published':'partial',updatedAt:new Date().toISOString()}:p)}));
      }
      else if (job.kind!=='sync') await updateTenantFollowUpsWorkspace(job.user_id,ws=>({...ws,drafts:ws.drafts.map(d=>d.id===job.source_id?{...d,status:'sent',sentAt:new Date().toISOString(),updatedAt:new Date().toISOString()}:d)}));
    } catch(error) { console.error('[scheduler] secondary update failed',error); }
  }
  checked(await schedulerDb().from('scheduler_heartbeat').upsert({id:'execution',last_seen_at:new Date().toISOString(),detail:{status:outcome.status}}));
  return {status:outcome.status};
}
