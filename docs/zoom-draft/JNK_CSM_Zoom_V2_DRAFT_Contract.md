# JNK CSM feed v2 — optional Zoom attendance draft

**10 November 2026. NOT IMPLEMENTED, DEPLOYED OR AUTHORIZED FOR LIVE CONSUMER READS.**

Use this contract, `JNK_CSM_Zoom_V2_DRAFT_Schema.json` and `JNK_CSM_Zoom_V2_DRAFT_Fictional_Fixture.json` to test a consumer offline. The proposed attendance rules have not been approved and do not change the existing overall traffic light. The full operational/threshold proposal is in `JNK_Zoom_Attendance_Proposal.md`.

## Version and access isolation

The current live v1 endpoint, `GET /api/exports/csm/clients`, stays unchanged and continues to require exactly four sources. Never add `zoom` silently to a v1 response. The future proposed endpoint is:

```text
GET /api/exports/csm/v2/clients
schemaVersion: 2
```

This is a **draft route**, not a link to a working feed. It must remain unpublished/disabled until the measurement implementation is reviewed, Grok validates the contract offline, and the owner separately approves publication/access. The existing v1 credential currently grants only its approved v1 path; authorizing v2 needs an explicit reviewed scope extension. Do not rotate, copy, export or reuse provider/platform/staff credentials for this draft.

Future v2 would retain dedicated Bearer authentication, HTTPS, private/no-store, no browser CORS, gate-before-query, a shared bounded read guard, default page size 100/max200 and opaque signed terminating cursors. It must read persisted approved attendance metadata only; opening the feed must not trigger Zoom calls, synchronization, scoring, writes or AI. Raw bodies, names and headers remain excluded/redacted in diagnostics as appropriate. All other endpoints remain protected by their existing authorization.

## Base fields are unchanged

The existing client ID/name, current assigned coach/provenance, stored `trafficLight`, fixed `riskReason`, case `followUpDate` and `sourceFreshness` retain v1 types, null handling and permitted combinations. Null existing assessment is not GREEN and has null reason/case dates. RED still uses only approved safe generic Head Coach/dashboard review reasons. A Zoom candidate never replaces or raises the existing stored light, changes follow-up dates, or implies outreach permission.

The original global `generatedAt`, pagination and check-in/Client Tracker/Trainerize coverage fields retain their v1 semantics. `generatedAt` is not source freshness. Client JNK Tracker stays its reference/baseline role, and Trainerize activity remains informational/messages excluded.

## Exactly four sources, optionally one fifth

The only permitted source order is:

```text
ghl_roster, ghl_surveys, checkin_monitor, trainerize[, zoom]
```

The sources array has length four or five only, with exact fixed names/order, no duplicates/unknown names/additions/reordering. The optional fifth `zoom` source uses the existing source-health shape: fixed `source`, existing status enum, nullable UTC `lastSuccessAt` and nullable integer `ageSeconds`. Its timestamp and age must be null together, and non-null ages must be computed accurately from `generatedAt`; future/invalid freshness is unknown. API-success health is not evidence that every eligible report or identity is complete.

When `zoom` is present, **every returned client must have `zoomAttendance`**, even if Zoom data is missing. When `zoom` is absent, all clients must omit `zoomAttendance`. Do not turn missing Zoom data into zero, omit an unknown requested source, or change the population to only attendees.

## Per-client `zoomAttendance`

All fields below belong to one strict object; extra fields are rejected. Nothing contains attendee email, Zoom participant/meeting IDs, call topics, raw reports, duration, recording/replay content or free-text notes.

`windowStart` and `windowEnd` are UTC ISO timestamps for a trailing 28-day interval `[start,end)`, ending at that response's calculation time. The fixture ends at 10 November 2026 12:00 UTC; timestamps are fictional. Compare complete meeting instances, not recurring numeric meeting IDs or registration counts.

`callsOffered` is a nonnegative integer or null. It counts the explicitly approved group-call instances actually held while this client had verified active access, within the window, excluding pre-enrollment, verified pauses/ineligibility and the proposed first-14-day onboarding grace. All active clients are offered every client group call, as the owner confirmed. That policy does not prove anybody was personally able to attend each live time. Unknown eligibility/history means null denominator, not four assumed calls.

`callsAttended` is a nonnegative integer or null. It counts unique admitted attendance established by an exact unique active-GHL email match in successfully completed instance reports. Reconnects/devices count once per instance; waiting-room-only rows do not establish attendance. With a partially covered window it may be a positive lower bound from the completely fetched subset, not proof of completeness or of zero misses. Do not commit half-fetched participant pages as complete attendance facts. Unverified identity or unavailable reports require null, never fabricated zero.

`callsWithReports` is a nonnegative integer or null counting offered instances with successfully and completely fetched participant reports. In a valid counted set, attendance ≤ completed reports ≤ offered calls. Provider pagination failures keep the instance's report incomplete. A call without an available report is not silently removed from the known denominator.

`attendanceShare` is a number from 0 through1 or null. A numeric share requires a verified identity, verified eligible denominator greater than0 and complete reports, and equals `callsAttended/callsOffered`. The value is null if identity/eligibility/coverage is unknown or partial. Zero is valid only when verified evidence establishes zero admitted attendance for the offered instances.

`missedLastTwoCalls` is boolean or null. True means two consecutive **eligible** latest call outcomes are both verified misses; false means those two outcomes are verified and not both missed. Fewer than two eligible instances, missing outcomes, unresolved identity or the unavailable report covering one of those calls means null. Never scan across an unknown intervening call and claim a consecutive pattern.

`identityStatus` is `VERIFIED` or `UNVERIFIED`. A blank/different/ambiguous Zoom email is not a GHL absence. An earlier positive match does not automatically resolve every later unidentified join.

`coverageStatus` is `COMPLETE`, `PARTIAL`, `UNAVAILABLE` or `UNKNOWN`. Complete means the scoped data used to establish this client's offered/attended outcomes are complete, not merely HTTP200. Unknown/missing coverage never becomes low attendance.

`eligibilityStatus` is `ELIGIBLE`, `ONBOARDING_GRACE` or `UNVERIFIED`. The first14days and uncertain history/access are unscored; known live-time constraints still need human context and must not be inferred into a client motive. No automatic program/Zoom settings change or new personal availability data is authorized here.

`lastSuccessfulSyncAt` is a UTC ISO timestamp or null for the latest successfully fetched/persisted approved Zoom data underlying this projection. Partial data may retain a timestamp but must remain partial. It is not the time the consumer opened the response and not a promise of complete attendance coverage.

`scoringApplied` is exactly false and `thresholdsApproved` is exactly false in this draft. They distinguish measurement/preview from the unchanged overall retention score. Any later scoring-enabled contract requires another explicit contract and owner approval; consumers cannot turn these flags on themselves.

`proposedTrafficLight` is `GREEN`, `YELLOW` or null only. Standalone Zoom RED is forbidden. It is a preview of the unapproved recommendation, not current client risk or permission for alerts. Eligible verified clients need at least two offered calls and complete coverage before a non-null candidate. Verified zero attendance gives YELLOW with the specific `ZOOM_NO_VERIFIED_ATTENDANCE` code. Otherwise latest-two verified misses takes YELLOW priority, then at least half gives GREEN, otherwise positive below-half gives YELLOW. New, unknown, missing, no-offer and too-few-call states remain null. This zero-first reason choice does not change the color compared with recency-first; it identifies the more specific verified zero pattern.

`reasonCode` is one closed code; its meaning must be displayed as fixed text from this contract, never inferred from private notes:

- `ZOOM_AT_LEAST_HALF`: verified admitted attendance is at least half, without the recency override; GREEN preview.
- `ZOOM_BELOW_HALF`: some verified attendance but fewer than half; YELLOW preview.
- `ZOOM_LAST_TWO_MISSED`: latest two eligible call outcomes are verified misses; YELLOW preview even if the ratio is at least half.
- `ZOOM_NO_VERIFIED_ATTENDANCE`: zero attendance is established against a verified complete eligible set; YELLOW preview, not merely no matched email.
- `ZOOM_ONBOARDING_GRACE`: first14days exempt from this candidate; null preview.
- `ZOOM_IDENTITY_UNVERIFIED`: exact identity cannot be established; null attendance/share/recency/candidate.
- `ZOOM_ELIGIBILITY_UNVERIFIED`: historical active/access denominator unknown; null offered count/share/candidate.
- `ZOOM_REPORTS_INCOMPLETE`: scoped reports/outcomes missing, unknown, incomplete or unavailable; null share/candidate, with known positive lower bounds only where justified.
- `ZOOM_NO_ELIGIBLE_CALLS`: confirmed no eligible offered calls; null share/candidate, not 0% attendance.
- `ZOOM_TOO_FEW_CALLS`: fewer than two eligible calls; no candidate, even if a positive attendance ratio can be described informationally.

These codes are confined to `zoomAttendance`, not additions to the existing overall `riskReason` vocabulary. No `UNKNOWN_LOW_ATTENDANCE`, cancellation, motivation, dissatisfaction, financial or personal reason may be inferred.

## Structural and semantic validation

Use JSON Schema 2020-12 with the draft's exact source/cardinality/field/code restrictions. Basic schema validation alone cannot establish report completeness, identity, historical eligibility, 28-day arithmetic, count ordering, exact ratio, source-age correctness or the recency/threshold algorithm. The producer and consumer need supplementary semantic checks; the supplied generator tests fictional values only. Do not claim production integration/rule tests from this package.

No positive color is a statement that the client attended every call. No null is a miss. A partial result is not cancellation/nonresponse. Replay watching is not tracked and cannot be credited or penalized as if verified.

## Review gates and current status

Zoom OAuth sign-in is confirmed, but participant-report capability/permissions and production transport are not verified; connector search-capability discovery failed. The owner has confirmed every active client is offered every group call. The actual group-call links/IDs/hosts and scheduling timezone are still needed. No meeting content or real participant email was read.

After the owner reviews the proposal, approve measurement-only implementation first, leaving scoring off. Verify source scopes and safe report coverage with the identified meetings. Grok should test this contract/fixture offline and return truthful consumer compatibility results. Publish/enable v2 only under separate approval, leaving v1 unchanged. Apply any attendance scoring thresholds only after their explicit final approval; the existing Trainerize-informational and human-reviewed RED protections remain in place unless a separately reviewed rule is authorized.

The previous one-client v1 connection authorization does not grant real v2 reads, recurring polling, alerts, Slack destinations or more data sharing. No new job or action is created by this document.
