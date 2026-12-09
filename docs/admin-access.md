# Staff access and emergency procedure

## Source of truth
Admin access comes only from `public.platform_staff` (role + status). Nothing in code or
environment variables grants access. Every privileged request re-reads the record, so a
suspension or revocation applies on the user's very next request, even with an open session.
If the record can't be read, the request is refused (503).

## Roles
| Role | Can do |
| --- | --- |
| Super Admin | Everything, including staff management, system settings and exports |
| Support | View, moderate merchants, open support (impersonation) sessions |
| Moderator | View and moderate merchants, orders, products, channels |
| Finance Admin | View, refunds, credits, plans and pricing |

All staff must use an authenticator app (two-step verification) before any admin tool works.

## Lifecycle
Admin → Staff access: create an invitation (email, role, reason) and send the one-time link
(valid 72 h). The invitee signs in with that email, sets up two-step verification and accepts.
Super Admins can suspend, reactivate, change role or revoke (permanent). The last permanent
Super Admin can't be removed. Every change is audited with a reason.

## Impersonation limits
Max 30 minutes; requires purpose, ticket reference and reason; "view only" by default.
Payments, refunds, payouts, billing, account deletion/export, channel connections and OAuth are
always blocked. The admin's staff record and MFA are rechecked on every impersonated request.

## Emergency (break-glass) access
Only the database owner can run this, from the Supabase SQL editor:

```sql
select private.grant_emergency_super_admin('person@example.com', 'Reason with incident ref', 120);
```

It grants Super Admin for 15–240 minutes (default 120), records `emergency_access_granted` in
the audit log, and expires automatically. Remove early with Admin → Staff access → Revoke, or:

```sql
update public.platform_staff set status = 'suspended', suspended_at = now() where email = 'person@example.com';
```
After use, review the audit log for actions during the window.
