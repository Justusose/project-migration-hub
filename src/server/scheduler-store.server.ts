import { getPgAdminClient, PostgresRequiredError } from './postgres-db.server';
import type { SchedulerJob } from '../lib/scheduler';
import { sanitizeDiagnosticError } from './domains/scheduler/service';

export function schedulerDb() {
  const db = getPgAdminClient();
  if (!db) throw new PostgresRequiredError('scheduler_jobs', 'Server database credentials missing');
  return db;
}

export function checked<T>(response: { data: T; error: { message: string } | null }): T {
  if (response.error) throw new Error(response.error.message);
  return response.data;
}

export async function claimJob(id: string, revision: number): Promise<SchedulerJob | null> {
  const rows = checked(
    await schedulerDb().rpc('selliboo_claim_scheduler_job', { p_id: id, p_revision: revision }),
  ) as SchedulerJob[];
  return rows[0] ?? null;
}

export async function finishJob(
  job: SchedulerJob,
  status: string,
  result: Record<string, unknown>,
  providerId: string | null = null,
  error: string | null = null,
) {
  if (!job.lease_token) throw new Error('Missing execution lease');
  checked(
    await schedulerDb().rpc('selliboo_finish_scheduler_job', {
      p_id: job.id,
      p_lease: job.lease_token,
      p_status: status,
      p_provider_id: providerId,
      p_result: result,
      p_error: error,
    }),
  );
}

export interface RecoverSchedulerOutcome {
  requeued: number;
  failed: number;
  markedUnknown: number;
  /** Backwards-compatible alias showing how many jobs were moved back to scheduled (always 0). */
  redispatched: number;
}

/**
 * Recovers jobs stuck in `processing` past their lease timeout.
 * Because `provider_id` is only saved after the external request finishes, an expired
 * processing job may already have posted or sent a message. It MUST be marked `unknown`
 * for manual review and never auto-requeued.
 */
export async function recoverScheduler(nowMs = Date.now()): Promise<RecoverSchedulerOutcome> {
  const db = schedulerDb();
  const nowIso = new Date(nowMs).toISOString();
  const stuck = (checked(
    await db
      .from('scheduler_jobs')
      .select('id, provider_id, status')
      .eq('status', 'processing')
      .lt('lease_until', nowIso)
      .limit(200),
  ) ?? []) as Array<Pick<SchedulerJob, 'id' | 'provider_id' | 'status'>>;

  let markedUnknown = 0;

  for (const job of stuck) {
    const errorMessage = job.provider_id
      ? 'Execution lease expired after provider ID was captured. Reconcile before retrying; automatic resubmission blocked.'
      : 'Execution lease expired. Provider outcome must be checked manually before retrying; automatic resubmission blocked.';
    checked(
      await db
        .from('scheduler_jobs')
        .update({
          status: 'unknown',
          lease_until: null,
          last_error: sanitizeDiagnosticError(errorMessage),
        })
        .eq('id', job.id)
        .eq('status', 'processing'),
    );
    markedUnknown++;
  }

  checked(
    await db.from('scheduler_heartbeat').upsert({
      id: 'recovery',
      last_seen_at: nowIso,
      detail: {
        requeued: 0,
        failed: 0,
        markedUnknown,
        redispatched: 0,
      },
    }),
  );

  return { requeued: 0, failed: 0, markedUnknown, redispatched: 0 };
}
