# Selliboo production scheduling

## Activation

The Inngest connection is linked. Publish the updated application, then sync its public serve endpoint in the Inngest dashboard:

`https://<published-app-host>/api/public/scheduler`

Use the actual published hostname, not a localhost or editor URL. Register both functions: `execute-scheduled-job` and `scheduler-hourly-recovery`. Only one production environment should receive production events. The SDK checks incoming signatures; unsigned requests return 401. Do not expose signing keys in browser code.

The application currently has no published URL recorded by Lovable. Production sync and real provider acceptance tests are not yet completed. The connector alone does not register a deployed application.

## Timing commitment

- UTC execution times are persisted; merchant pages display the job's IANA timezone.
- Normal-operation target: execution starts within **2 minutes** of the selected time, conditional on hosting, Inngest and provider availability. This is a target awaiting production measurement, not a verified SLA.
- Event dispatch failure: an hourly recovery check at minute 38 redispatches scheduled jobs; worst-case recovery discovery is approximately **60 minutes**, plus provider/hosting delays. This check runs **24 times per day**, trading slower outage recovery for fewer recurring resource costs; normal delivery uses durable waits, not polling.
- No finite delivery guarantee during outages, revoked permissions, missing consent, closed messaging windows or provider uncertainty. Such jobs remain visible as blocked or unknown.

## Safety and supported execution

Facebook/Instagram scheduled posts execute one job per target; a successfully published target is never retried because another target failed. Approved follow-ups and reminders use the existing saved customer drafts. WhatsApp notifications support live-approved, parameter-free templates. Eligible social-content sync jobs support Facebook and Instagram. TikTok automatic publishing/messaging is not enabled by this implementation.

Edits, pause/resume and cancellation increment the job revision; old Inngest invocations cannot claim the job. Cancellation after a claim is refused rather than pretending that an in-flight provider request was stopped. Completed and unknown jobs cannot be retried. Preflight-blocked jobs can be retried after eligibility is corrected. Recovery treats expired processing leases as unknown, never as ready to send again.

Known post identifiers can be checked against the connected provider's latest 100 posts. If no identifier was returned, automatic content matching or resubmission is intentionally prohibited: an operator must inspect the provider account. This prevents duplicates but means some lost-response jobs require manual resolution. WhatsApp success means the provider accepted a message identifier, not proof of customer delivery; delivery-receipt reconciliation into scheduler jobs is not yet implemented.

Imported legacy schedules are paused for merchant review and approval. New Social Studio schedules use persistent jobs; the old browser-driven run endpoint returns 410. Existing follow-up scheduling creates persistent jobs. Manual sending of a draft managed by an active scheduler job is blocked.

## Production acceptance checklist

1. Confirm the two functions are registered against the published endpoint; confirm recovery heartbeat on `/admin/scheduler`.
2. As an authorized seller, create a Facebook draft and an Instagram media draft, schedule at least five minutes ahead, then close the browser.
3. Edit one schedule, pause/resume another, and cancel another before claiming. Check history and verify the cancelled job created no provider content.
4. Invoke the same revision twice and confirm one provider post identifier and one actual post. Unit and real-SQL tests cover the claim; real provider verification is still required.
5. Revoke an asset permission or customer consent before execution and verify a blocked job with no provider submission.
6. Test a permitted customer reply and a parameter-free WhatsApp template with recorded consent, outside quiet hours and frequency caps.
7. Simulate a lost provider response and ensure the job remains unknown with no automated resend.
8. Measure run time minus scheduled UTC time and document whether the two-minute target is met.

## Verification performed

31 targeted tests pass: real PostgreSQL SQL via PGlite, concurrent claims, edits, cancellation, pause/resume, fenced completion, lost replies, duplicate mocked provider invocations, consent and timezone/DST rules, and existing customer tests. Browser checks confirmed merchant/admin APIs reject signed-out callers and the callback rejects unsigned requests. Signed-in merchant/admin screens and real provider results remain unverified because a session cannot be minted for this user-managed authentication backend.

The pre-existing Supabase leaked-password protection warning remains a separate account setting; these migrations introduced no new database warnings.