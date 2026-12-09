import { describe,it,expect } from 'vitest';
import { localInputToUtc,communicationEligibility,ScheduleJobSchema } from '../lib/scheduler';
const now=Date.parse('2026-12-09T12:00:00Z');
const eligible={consent:true,optedOut:false,lastInboundAt:'2026-12-09T11:00:00Z',now,template:false};
describe('scheduled communication rules',()=>{
 it('blocks withdrawn consent',()=>expect(communicationEligibility({...eligible,consent:false})).toBe('Customer consent is missing or revoked'));
 it('blocks opted-out customers even with template approval',()=>expect(communicationEligibility({...eligible,optedOut:true,template:true})).toBe('Customer opted out'));
 it('blocks freeform messages at the 24-hour boundary',()=>expect(communicationEligibility({...eligible,lastInboundAt:'2026-12-08T12:00:00Z'})).toBe('Messaging window closed; use an approved WhatsApp template'));
 it('allows a currently eligible customer reply',()=>expect(communicationEligibility(eligible)).toBeNull());
 it('allows approved templates with consent outside the reply window',()=>expect(communicationEligibility({...eligible,template:true,lastInboundAt:null})).toBeNull());
 it('stores Lagos local time as UTC',()=>expect(localInputToUtc('2026-12-09T13:00','Africa/Lagos')).toBe('2026-12-09T12:00:00.000Z'));
 it('rejects ambiguous daylight-saving time',()=>expect(()=>localInputToUtc('2026-11-01T01:30','America/New_York')).toThrow('ambiguous'));
 it('rejects nonexistent daylight-saving time',()=>expect(()=>localInputToUtc('2026-03-08T02:30','America/New_York')).toThrow('unavailable'));
 it('rejects invalid merchant timezones',()=>expect(ScheduleJobSchema.safeParse({kind:'post',sourceId:'p',platform:'facebook',runAt:'2026-12-10T10:00:00Z',timezone:'Invalid/City'}).success).toBe(false));
});
