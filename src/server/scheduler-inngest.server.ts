import { Inngest } from 'inngest';
import { serve } from 'inngest/edge';
import { z } from 'zod';
import { runSchedulerJob } from './scheduler-execution.server';
import { recoverScheduler } from './scheduler-store.server';

export function schedulerServe(request:Request) {
  const signingKey = process.env['INNGEST_SIGNING_KEY'];
  if (!signingKey) return new Response('Scheduling service unavailable',{status:503});
  const client = new Inngest({id:'selliboo-scheduler',signingKey});
  const scheduled = client.createFunction({id:'execute-scheduled-job',retries:3,triggers:[{event:'selliboo/job.scheduled'}]},async ({event,step})=>{
    const data = z.object({jobId:z.string().uuid(),revision:z.number().int().positive(),runAt:z.string().datetime({offset:true})}).parse(event.data);
    await step.sleepUntil('wait-for-utc-execution',new Date(data.runAt));
    return step.run('claim-revalidate-and-execute',()=>runSchedulerJob(data.jobId,data.revision));
  });
  const recovery = client.createFunction({id:'scheduler-hourly-recovery',retries:3,triggers:[{cron:'38 * * * *'}]},async ({step})=>step.run('recover-undispatched-jobs',recoverScheduler));
  const monitor = client.createFunction({id:'ops-health-monitor',retries:1,triggers:[{cron:'*/5 * * * *'}]},async ({step})=>step.run('run-health-monitor',async()=>{const {runMonitor}=await import('./ops-alerts.server');const o=await runMonitor();return {opened:o.opened,resolved:o.resolved,notified:o.notified};}));
  const webhookDrain = client.createFunction({id:'webhook-queue-drain',retries:2,triggers:[{cron:'* * * * *'}]},async ({step})=>step.run('drain-webhook-queue',async()=>{const [{executeVerifiedWebhookJob},{drainWebhookQueue,recoverStuckWebhookJobs,registerWebhookJobExecutor}]=await Promise.all([import('./domains/webhooks/handlers'),import('./webhook-reliability.server')]);registerWebhookJobExecutor(executeVerifiedWebhookJob);const recovered=await recoverStuckWebhookJobs();const drained=await drainWebhookQueue({limit:25,trigger:'cron',recoverStuck:false,recoveredCountOverride:recovered.recoveredIds.length});return {recovered:recovered.recoveredIds.length,processed:drained.processed,completed:drained.completed,retried:drained.retried,deadLettered:drained.deadLettered};}));
  const handler = serve({client,functions:[scheduled,recovery,monitor,webhookDrain]});
  return handler(request);
}
