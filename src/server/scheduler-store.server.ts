import { getPgAdminClient, PostgresRequiredError } from './postgres-db.server';
import type { SchedulerJob } from '../lib/scheduler';

export function schedulerDb() {
  const db = getPgAdminClient();
  if (!db) throw new PostgresRequiredError('scheduler_jobs', 'Server database credentials missing');
  return db;
}
export function checked<T>(response: { data: T; error: { message: string }|null }): T {
  if (response.error) throw new Error(response.error.message);
  return response.data;
}
export async function wakeSchedulerJob(job: SchedulerJob) {
  if (job.status !== 'scheduled') return;
  const key = process.env['INNGEST_API_KEY']; const gateway = process.env['LOVABLE_API_KEY'];
  if (!key || !gateway) throw new Error('Automatic scheduling service is not connected');
  const response = await fetch('https://connector-gateway.lovable.dev/inngest/e/', {
    method:'POST', headers:{ Authorization:`Bearer ${gateway}`, 'X-Connection-Api-Key':key, 'Content-Type':'application/json' },
    body:JSON.stringify({ id:`scheduler-${job.id}-${job.revision}`, name:'selliboo/job.scheduled', data:{jobId:job.id, revision:job.revision, runAt:job.run_at} }),
  });
  if (!response.ok) { console.error('[scheduler] event failed', response.status); throw new Error('Job saved, but automatic delivery needs reconnection; the recovery service will retry dispatch'); }
}
export async function claimJob(id: string, revision: number): Promise<SchedulerJob|null> {
  const rows = checked(await schedulerDb().rpc('selliboo_claim_scheduler_job', {p_id:id,p_revision:revision})) as SchedulerJob[];
  return rows[0] ?? null;
}
export async function finishJob(job: SchedulerJob, status: string, result: Record<string,unknown>, providerId: string|null = null, error: string|null = null) {
  if (!job.lease_token) throw new Error('Missing execution lease');
  checked(await schedulerDb().rpc('selliboo_finish_scheduler_job', { p_id:job.id,p_lease:job.lease_token,p_status:status,p_provider_id:providerId,p_result:result,p_error:error }));
}
export async function recoverScheduler() {
  const db = schedulerDb();
  checked(await db.from('scheduler_jobs').update({ status:'unknown',last_error:'Execution lease expired. Provider outcome must be reconciled; automatic resubmission blocked.' }).eq('status','processing').lt('lease_until',new Date().toISOString()));
  const jobs = checked(await db.from('scheduler_jobs').select('*').eq('status','scheduled').order('run_at').limit(200)) as SchedulerJob[];
  for (const job of jobs) await wakeSchedulerJob(job);
  checked(await db.from('scheduler_heartbeat').upsert({id:'recovery',last_seen_at:new Date().toISOString(),detail:{redispatched:jobs.length}}));
  return {redispatched:jobs.length};
}
