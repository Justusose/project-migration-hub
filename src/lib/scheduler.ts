import { z } from 'zod';

export const ScheduleJobSchema = z.object({
  kind: z.enum(['post', 'follow_up', 'reminder', 'template_notification', 'sync']),
  sourceId: z.string().trim().min(1).max(140),
  platform: z.enum(['facebook', 'instagram', 'whatsapp', 'tiktok']),
  runAt: z.string().datetime({ offset: true }),
  timezone: z.string().min(1).max(80).refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
  }, 'Choose a valid timezone'),
  templateName: z.string().trim().min(1).max(100).regex(/^[a-z0-9_]+$/).optional(),
  templateLanguage: z.string().trim().min(2).max(16).regex(/^[A-Za-z_]+$/).optional(),
  templateVariables: z.record(z.string().max(1000)).optional(),
});
export type ScheduleInput = z.infer<typeof ScheduleJobSchema>;
export interface SchedulerJob {
  id: string; user_id: string; kind: ScheduleInput['kind']; source_id: string;
  platform: ScheduleInput['platform']; run_at: string; timezone: string; revision: number;
  status: 'scheduled'|'paused'|'cancelled'|'processing'|'succeeded'|'blocked'|'unknown'|'failed';
  attempts: number; provider_id: string|null; lease_token: string|null; last_error: string|null;
  result: Record<string, unknown>|null; created_at: string;
  payload: { templateName?: string; templateLanguage?: string; templateVariables?: Record<string, string> };
}
export function communicationEligibility(input: { consent: boolean; optedOut: boolean; lastInboundAt: string|null; now: number; template: boolean }) {
  if (input.optedOut) return 'Customer opted out';
  if (!input.consent) return 'Customer consent is missing or revoked';
  if (!input.template && (!input.lastInboundAt || !Number.isFinite(Date.parse(input.lastInboundAt)) || input.now - Date.parse(input.lastInboundAt) >= 24 * 60 * 60 * 1000 || Date.parse(input.lastInboundAt) > input.now)) return 'Messaging window closed; use an approved WhatsApp template';
  return null;
}
export function localInputToUtc(value: string, timezone: string): string {
  const candidate = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(candidate)) throw new Error('Choose a valid date and time');
  const format = (ms: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).format(new Date(ms)).replace(' ', 'T');
  const matches: number[] = [];
  // Handles fractional-hour offsets and rejects ambiguous/nonexistent DST wall times.
  for (let offset = -14 * 60; offset <= 14 * 60; offset += 15) {
    const ms = candidate + offset * 60000;
    if (format(ms) === value) matches.push(ms);
  }
  if (matches.length !== 1 || matches[0] === undefined) throw new Error('This local time is ambiguous or unavailable; choose another time');
  return new Date(matches[0]).toISOString();
}
