# Focused read-only review — 2026-10-29

**Scope reviewed:** stable auth/access, retention event/cycle/risk/task/report services, webhook route contract, schema/migration, and frontend queue/detail/follow-up/report contract. Existing reported check/test results were not rerun. The in-progress `server/integrations/ghl.ts` / `syncGhl` work and forthcoming source-owner mapping were deliberately excluded.

## Confirmed material defects

### P0 — Normal UI outcome choices do not match the server’s canonical keys, so follow-up stopping, task progression, outcomes, and reports fail

**Evidence:** `client/src/pages/CaseDetail.tsx:49-60,223-231` submits display labels such as `Outreach`, `Client response`, `Requested space`, `False positive`, `Resolution`, `Renewal`, and `Cancellation`. The router accepts arbitrary matching strings (`server/retention/router.ts:65-72`) and persists them unchanged (`server/retention/service.ts:723-739`). Server behavior instead checks lowercase snake-case keys: `outreach`, `response`, `resolved`, `requested_space`, and `false_positive` (`server/retention/service.ts:388-443,720-742`).

**Impact:** An ordinary UI-recorded outreach never completes the initial task or creates later recommendations; a response/request for space never stops follow-up; resolution, renewal, cancellation, and false-positive selections do not create the structured outcomes used by reporting. This contradicts the UI’s claim that recommendations stop on a response, resolution, or request for space (`client/src/pages/FollowUps.tsx:49-54`).

**Minimal fix:** Use a shared, server-validated enum of canonical keys. Submit keys from the UI and render friendly labels separately (or map labels exactly once at the API boundary). Reject unknown `kind`/`outcome` values; add integration tests covering each selectable UI option and its expected task/outcome effect.

### P1 — Result events can mark a future cycle missed or late/completed; submission timestamps have no chronology guard

**Evidence:** The webhook contract only requires ISO-shaped values and presence for completion (`server/retention/routes.ts:31-37,43-61`). Ingestion will create a cycle from a result event with any supplied `dueAt` (`server/retention/service.ts:348-354`) and applies `checkin_missed` or `checkin_completed` without comparing `dueAt`, `openedAt`, `submittedAt`, or `occurredAt` to the current time or each other (`server/retention/service.ts:362-376`). A premature miss followed by completion becomes `late` by design (`server/retention/rules.ts:194-209`), even if that cycle is still future-dated.

**Impact:** A malformed, misconfigured, or out-of-order authenticated source event can create a future miss/risk signal; a later submission can record an impossible late completion for a future cycle. Future or pre-opening `submittedAt` values are also stored as apparent client history.

**Minimal fix:** Reject `checkin_missed` when the resolved cycle due time is later than a small clock-skew allowance; reject future `occurredAt`/known `submittedAt` and known submissions before `openedAt`; never allow a missed-to-late transition while the cycle is future-dated. Preserve legitimate early (before-due) completions. Add boundary tests.

### P1 — `client_updated` is permanently deduplicated per contact, so future eligibility/cadence/coach corrections are ignored

**Evidence:** The semantic key is always `contactId:profile` when a client update lacks cycle/due data (`server/retention/service.ts:309-315`). `eventAlreadyProcessed` treats that key as a duplicate (`server/retention/service.ts:274-280`), and the schema enforces its uniqueness per source/event type (`drizzle/schema.ts:142-175`). Therefore, after the first `client_updated`, every later update for the same contact returns `{ duplicate: true }` before `upsertSourceClient` runs.

**Impact:** Legitimate source corrections to active/paused/cancelled state, cadence, and coach assignment will not land. That can leave a client in the wrong coach scope or allow obsolete eligibility/cadence data to drive later events. This is independent of the excluded forthcoming source-owner mapping implementation.

**Minimal fix:** Deduplicate exact deliveries by stable event ID; give profile updates a reliable source revision/version (or required update timestamp) in their semantic identity. If no reliable revision is available, reject the update rather than silently treating all future updates as duplicates. Test an initial update, a changed update, and a true retry.

### P1 — Survey allowlisting does not enforce the approved cadence mapping, so the wrong survey can satisfy a cycle

**Evidence:** `validateGhlPayload` accepts any approved survey ID for either weekly or biweekly results (`server/retention/routes.ts:46-55`). The test explicitly accepts a biweekly payload carrying a weekly survey ID (`server/retention/security.test.ts:44-46`). Cycle creation records the caller’s cadence and survey together without checking their approved relationship (`server/retention/service.ts:211-243`), and an existing cycle is completed without validating the incoming survey against its expected family (`server/retention/service.ts:348-376`).

**Impact:** A miswired weekly workflow can complete a biweekly cycle (and vice versa), masking a miss and corrupting cycle history/risk. This conflicts with the approved weekly/biweekly mapping; the two approved weekly versions should be interchangeable only for weekly cycles.

**Minimal fix:** Validate the survey family against the resolved cycle cadence: biweekly only accepts `sbZ92lskISzzgIpTNBAs`; weekly accepts either weekly ID; monthly remains disabled until explicitly mapped. For existing cycles, compare approved survey families rather than exact weekly form IDs. Change the mismatch test to reject.

### P1 — Outcome reporting both overclaims availability and uses misleading outcome definitions/denominators

**Evidence:** `reportsForCases` returns only Recorded cases, Re-engagement, and False positives (`server/retention/service.ts:582-601`); it omits required cancellation-after-intervention, renewal, barrier, early-tenure, coach/tenure/season, and workload measures instead of returning them unavailable. Yet the UI says unsupported cancellation, renewal, barrier, and pattern measures are “labeled Not available” (`client/src/pages/Reports.tsx:105-112`), when no corresponding rows exist. The “Re-engagement” numerator includes generic `response` outcomes (`server/retention/service.ts:594-600`), and the false-positive denominator is total outcome rows rather than the relevant distinct cases/assessments (`server/retention/service.ts:596-600`).

**Impact:** The report can label a response as re-engagement and presents false-positive counts against an unrelated, event-count denominator; unavailable required measures are silently omitted despite the UI claim. This defeats the plan’s actual-denominator/no-fabricated-measure requirement.

**Minimal fix:** Return each required measure with `value: null` and a clear coverage explanation until it has valid data. Count re-engagement only from its defined recorded outcome (or rename the metric to reflect responses); use distinct, relevant case denominators for false positives and intervention outcomes. Add report fixtures with multiple outcomes on one case and response-without-reengagement.

### P2 — Reused event IDs with a different semantic event are silently acknowledged as duplicates rather than surfaced as a data-quality conflict

**Evidence:** The duplicate lookup ORs an event-ID match with a semantic-key match (`server/retention/service.ts:274-280`) and returns duplicate immediately (`server/retention/service.ts:315,320`). `eventId` is globally unique in the table (`drizzle/schema.ts:167-174`), but no code compares an existing same-ID record’s event type/contact/cycle/payload before deciding it is a retry.

**Impact:** A corrected/repeated source event that reuses an identifier for a different client/cycle is silently dropped with HTTP 200/duplicate, rather than being reviewed as conflicting source data. That can conceal a missed profile/cycle update.

**Minimal fix:** Look up event ID and semantic key separately. Treat only an exact same immutable identity/payload as a retry; reject a same-ID/different-semantic record as a data-quality conflict. Scope the unique event-ID key by source if IDs are provider-scoped.

## Access/isolation result

No confirmed server-side coach-scope escape was found in the reviewed paths: live dashboard, detail, update, intervention, and draft retrieval all resolve staff access and scope case/client queries by the server-side mapped coach ID (`server/retention/access.ts:122-149`; `server/retention/service.ts:93-103,604-668,691-744`). The allowlist/bootstrap logic is not a first-user-admin grant (`server/retention/access.ts:86-109`).

## Explicitly not reviewed / not asserted

- The active in-progress GHL adapter, `syncGhl` router/settings work, and its planned source-coach ownership mapping; no finding above treats it as complete or defective.
- Live GHL workflow changes, actual deployed receiver behavior, webhook secret provisioning, scheduler registration/callback execution, database contents/migrations applied to a real database, and real Trainerize app-sync execution. No live mutation, browser activity, database access, configuration change, Git command, or test/check rerun was performed.
