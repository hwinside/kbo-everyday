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
  re-entering auth-js locks. Enrollment checks are not cached across writes.
- Community posts/comments/reports/profile writes have DB triggers, including
  SECURITY DEFINER RPC calls. Banned actors are checked against current auth.users,
  not just JWT expiry. API mutations through verified-user and setup also consult
  current session/device restrictions. Service-role maintenance remains possible.
- Sharing a device with an actively banned account denies activity on that device;
  it does NOT ban all connected accounts or deny those accounts on unrelated devices.
- No production SQL, sanctions, migration, privacy-policy publication or activation
  has been executed by this change.

## Deployment ordering and rollback

1. Independently review migration/QA and all affected API writes; exact-SHA GO.
2. Explicit owner merge approval; deploy schema first (enabled=false), then app.
3. Dedicated-account/native/browser QA, including old JWT direct REST and RPCs.
4. Enable only after those gates and scope/limitations are accepted. Flip the
   singleton enabled=false to stop enforcement without deleting data/bindings.
   Do not drop the schema while code calls the RPCs.

## Unresolved before activation (HOLD)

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
  request racing AuthContext enrollment. Authentication failure UX needs device-
  specific errors rather than a generic login prompt.
- Device-only restrictions need an audited operator interface for expiry, appeal,
  unblock and retention. Current scope derives from auth bans (not unimplemented
  write-only sanctions). Privacy-policy text and retention require follow-up.
- Browser SQL tests, spoofing/missing cookie, parallel enrollment, session refresh,
  signout/restart, two dedicated users/two devices, storage disabled, unrelated-user
  controls, API/DB bypass tests are required. Type checking is not end-user QA.
