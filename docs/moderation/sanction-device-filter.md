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

- **Activation blocker: account deletion removes live sanction evidence.**
  `moderation_device_accounts.user_id` cascades on Auth user deletion, and the
  live-ban join loses `banned_until`. A banned user deleting their account can
  therefore release the device and re-register. This draft does NOT prevent it.
  Before activation, independently review and implement either preservation of
  the remaining sanction on the device before deletion, or a sanctioned-account
  deletion gate. Define expiry, appeals/reversal and retention separately from
  the Auth account. Verify ban -> deletion -> same-device new account denial,
  unrelated-device access, expiry and legitimate unban. No such mechanism is
  implemented here; do not enable the filter until this gate passes.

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
  Activation prerequisite still pending: recognized API 409 must enroll then retry
  exactly once (never retry 403 or arbitrary errors); cover report/poll/setup callers
  and expired enrollment cache. This revision fixes the SQL blocker only.
  General authentication no longer gates unrelated API mutations.
- Feedback and DMs (including notify-admin) are deliberately outside the device
  gate to preserve appeals. This is not a claim that all DM abuse is prevented.
  One-line game reviews remain OUT of this draft pending explicit scope and a
  separate privileged-RPC audit; report submission itself is gated.
- Configuration unavailable/disabled and API RPC errors preserve legacy behavior;
  failures are not reported as unauthenticated. Protected DB triggers remain
  authoritative when DB enforcement is enabled. Enrollment network failure passes
  through to DB; it cannot turn off an active DB trigger.
- Auth bans are evaluated live through device/account joins; no sticky automatic
  blocked_until is written. Unban takes effect without another device update.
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
