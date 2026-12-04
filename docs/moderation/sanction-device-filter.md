# Sanction-linked device filter — review draft, NOT enabled

Owner: Samsoon. Source: CS thread 1796352680.361149, owner selected option 1
at 1796368993.711159. Normal account switching/account-count limits are excluded.

## Enforcement model

- Server issues a 256-bit pseudorandom, Secure/HttpOnly/__Host cookie (domain-separated
  HMAC issuance, stable for concurrent first requests of the same session). DB stores SHA256
  only. Statistics visitor_id, IP, user agent and FCM tokens are NOT identity proof
  and are not imported into enforcement tables.
- A cryptographically verified Supabase session is bound once to the device.
  RPC also checks auth.sessions ownership. Changing a cookie cannot rebind an
  existing session. Raw client device IDs cannot register/modify bindings.
- AuthContext starts enrollment; browser REST mutations await enrollment without
  re-entering auth-js locks. Successful enrollment is cached per session (bounded to 16); concurrent calls coalesce. Token refresh preserves the session cache.
- Community posts/comments/reports/profile/chat writes have DB triggers, including
  SECURITY DEFINER RPC calls. Banned actors are checked against current auth.users,
  not just JWT expiry. Explicit report/poll/setup mutations also consult
  current session/device restrictions. Service-role maintenance and third-party
  moderation UPDATEs bypass this sanction guard, not existing RLS/RPC authorization.
  Service-role INSERTs do NOT bypass the live author-ban check.
  Banned-user INSERTs and self UPDATEs remain denied.
- Sharing a device with an actively banned account denies activity on that device;
  it does NOT ban all connected accounts or deny those accounts on unrelated devices.
- No production SQL, sanctions, migration, privacy-policy publication or activation
  has been executed by this change.

## Deployment ordering and rollback

1. Independently review migration/QA and all affected API writes; exact-SHA GO.
2. Explicit owner merge approval; deploy schema first (enabled=false), then app.
3. Dedicated-account/native/browser QA, including old JWT direct REST and RPCs.
4. Deploy browser enrollment code with the deployment flag=true while DB enforcement
   remains false. Do not enable against old open tabs: require a reload/update or
   a measured rollout window confirming supported clients have the new code.
   Elapsed time alone does not prove old tabs are gone. Verify existing sessions
   enroll before enabling DB enforcement; otherwise keep activation on HOLD.
5. Enable only after those gates and scope/limitations are accepted. Flip the
   singleton enabled=false to stop enforcement without deleting data/bindings.
   Set NEXT_PUBLIC_SANCTION_DEVICE_FILTER=false and rebuild to remove browser calls entirely.
   Both deployment flag=true and DB enabled=true are required. Dedicated
   MODERATION_DEVICE_ISSUANCE_KEY is required; no service-role key reuse.

## Unresolved before activation (HOLD)

- **Implemented, independent validation pending: deletion preservation.** A
  BEFORE DELETE trigger on auth.users copies a still-active banned_until to the
  linked device blocked_until (maximum of existing restriction and remaining ban).
  Normal unban remains live; expired/unbanned deletion does not create a ban.
  Account/session links still cascade: no deleted UUID is retained in this ledger.
  Enrollment locks the Auth user before device rows to serialize with deletion.
  Expiry is the original ban expiry, not a restarted duration (including long bans).
  Operator reversal can clear/shorten the device restriction through service role;
  audited operator UI, appeals, retention/privacy policy remain activation gates.
  Independently test delete-vs-bind concurrency, multiple linked devices/accounts,
  longer existing device bans, expiry, clean deletion and new-account denial on
  the same device in real Supabase. Local fixtures do not prove those integrations.

- Existing telemetry cannot prove possession of the new cookie. Historical devices
  (including the incident devices) are NOT retrospectively blocked by this draft.
  Need an independently reviewed migration/enrollment strategy; never label the
  existing incident device blocked based only on this code.
- Clearing site data/reinstalling and obtaining a NEW auth session can appear as a
  new device. Native attestation/platform persistence is separate work, and is not
  a guarantee of physical-device identity either.
- setup/profile completion is gated. Direct Supabase OAuth/Auth account creation
  itself is NOT prevented; a before-user-created hook/trusted auth ingress is still
  required for literal pre-creation rejection. This PR must not claim signup blocked.
- Service-role mutation paths outside verified-user/setup require a complete caller
  audit before enabling. Existing API clients must await enrollment to avoid a first
  request racing AuthContext enrollment. Unbound API sessions now get 409
  device_enrollment_required (refresh/retry prompt), explicit denial gets 403.
  Report/poll/setup callers now enroll on exact 409 device_enrollment_required,
  invalidate the successful-session cache and replay once after successful bind.
  Cookie-only setup verifies cookie tokens server-side without auth.getSession.
  DB REST writes recover only the precise pre-write 403/42501
  device_enrollment_required trigger error; ordinary 403 and all other errors are
  never replayed. Failed enrollment never replays; a second denial returns as-is.
  Old already-open clients still need refresh before activation.
  General authentication no longer gates unrelated API mutations.
- Feedback and DMs (including notify-admin) are deliberately outside the device
  gate to preserve appeals. This is not a claim that all DM abuse is prevented.
  One-line game reviews remain OUT of this draft pending explicit scope and a
  separate privileged-RPC audit; report submission itself is gated.
- Configuration unavailable/disabled and API RPC errors preserve legacy behavior;
  failures are not reported as unauthenticated. Protected DB triggers remain
  authoritative when DB enforcement is enabled. Enrollment network failure passes
  through to DB; it cannot turn off an active DB trigger.
- Auth bans are evaluated live through device/account joins while users exist.
  Unban takes effect without another device update. Only deletion of an actively
  banned Auth user preserves its remaining ban independently on the device.
  auth.sessions ownership is still checked read-only at bind time but there is
  no FK into that managed table. Expired session-row retention needs a cleanup job.
- Missing empty device rows can be recreated from the SAME retained secret/hash,
  not a rotated identity. Do not purge active sanction evidence/accounts; deletion
  of evidence cannot be repaired by issuance logic. Malformed cookies stay denied.
- Device-only restrictions need an audited operator interface for expiry, appeal,
  unblock and retention. Current scope derives from auth bans (not unimplemented
  write-only sanctions). Privacy-policy text and retention require follow-up.
- Browser SQL tests, spoofing/missing cookie, parallel enrollment, session refresh,
  signout/restart, two dedicated users/two devices, storage disabled, unrelated-user
  controls, API/DB bypass tests are required. Type checking is not end-user QA.

## Owner-approved follow-up (2026-12-05)

- Order: complete both changes in PR #1667, Samsik independent exact-SHA review
  and real Supabase / two dedicated accounts / two devices QA, then request merge
  and activation separately. No production schema application is claimed here.
- GameChat transport pin updated only for the new import and report fetch wrapper;
  removing those two edits yields byte-identical prior GameChat source. Chat
  transport, payload and report success behavior are unchanged.
- qa:poll-route baseline failure (voter canSeeResults=true) remains a separate
  repair item; this revision does not claim it is green.
