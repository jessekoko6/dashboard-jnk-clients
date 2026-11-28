# JNK Client Care — read-only CSM results feed

**Implementation contract v1 — release confirmed 9 November 2026. Published, but disabled and not connected to Grok.**

Give this document to Grok Bot to prepare a consumer, not to migrate or rebuild the website. The existing app, database, authentication, scoring, integrations and native jobs stay on Manus. This document matches published release `2f5411d0da863708c8e82c0601686cbda2b6a1ed`. Publication is confirmed; explicit activation and protected key setup still must occur before live use. No real client rows or credentials are included here. See the accompanying maintainer test and release confirmations for validation scope and remaining access gates. Build-time “unpublished” labels in the unchanged schema/offline result fixtures describe their generation state, not the current release status.

**Schema-tightening update:** use this regenerated schema/documentation instead of the earlier same-day structural-only export. The earlier JSON tuple export did not explicitly close source cardinality, and not every runtime refinement was encoded in JSON Schema. The updated v1 validation now enforces exactly four ordered permitted sources and the full allowed traffic-light/reason/null matrix. No data fields, scoring rules or live integration behavior were added.

## 1. Connection after approved release and activation

```text
Method: GET
Origin: https://jnkcare-kthpgain.manus.space
Path: /api/exports/csm/clients
Format: application/json
Authentication: Authorization: Bearer <dedicated read credential>
```

This path is deployed but disabled: its unauthenticated GET returns HTTP 503 with fixed `FEED_UNAVAILABLE` JSON and private/no-store headers, without client data. Do not configure a consumer/routine or try another dashboard endpoint to obtain data before approved activation. The maintainer's disabled release check is not an authenticated client-data test.

The dedicated server-side secret name will be `JNK_CSM_EXPORT_READ_KEY`. A separate default-off enablement setting will be `JNK_CSM_EXPORT_ENABLED`. Enter the same new, high-entropy value into the app's registered protected secret-input surface and the bot host's protected secret storage. Do not paste it into chat, a Grok prompt, source files, configuration examples, browser storage, screenshots or logs. The app must fail closed unless explicitly enabled with a valid configured credential.

The key must be a new random base64url-style value: 43–128 characters from letters, digits, underscore and hyphen, with no spaces or prefix. Generate at least 32 cryptographically random bytes; format checking alone does not measure entropy. `JNK_CSM_EXPORT_ENABLED` is enabled only by the exact lowercase string `true`. No real CSM key has been requested or configured. Later setup must arrange protected production configuration and verify the loaded runtime; it is not authorized by the disabled-publication approval.

The credential grants only this endpoint's limited read projection. It is not a staff login, Head Coach identity, Manus API key, database password, GHL token, Trainerize token or webhook security key. It must not authorize any other route. Do not forward it to a different host or follow authentication redirects with it. Server-to-server HTTPS only; no browser CORS access or token in URL/query string.

## 2. Population and permitted client fields

The feed contains imported **active/current clients**, using the existing active-work eligibility rule: active GHL eligibility and no explicit false GHL roster-presence marker. Paused, cancelled, completed, unknown-eligibility and confirmed roster-absent records are excluded. Preserve the existing null/legacy marker semantics. Filter before pagination, and start from clients rather than only flagged cases.

| Field | Type | Meaning and limit |
| --- | --- | --- |
| `clientId` | string | Existing internal dashboard ID. Not an external GHL/Trainerize identifier. |
| `clientName` | string | Existing display name, permitted for this private feed. |
| `assignedCoach.id` | string or null | Existing internal assignment ID, or null for unassigned/invalid mappings. |
| `assignedCoach.name` | string or null | Current assignment label; not a membership or login grant. Null for unassigned. |
| `assignedCoach.source` | enum | `GHL_CONTACT_OWNER`, `GHL_CUSTOM_FIELD`, `TRACKER_REFERENCE`, `UNASSIGNED` or `UNKNOWN`. Do not present a tracker/custom-field fallback as a verified Contact Owner. |
| `trafficLight` | enum or null | Stored `GREEN`, `YELLOW`, `RED`, `INSUFFICIENT DATA`; null when no stored assessment exists. Never default null to GREEN. |
| `riskReason` | object or null | Fixed `code` and `text` from the closed vocabulary below; never original free-text reason. Null when no case exists. |
| `followUpDate` | UTC ISO timestamp or null | Stored case `followUpDue`, not necessarily the next open task deadline. Not an outreach command. |
| `sourceFreshness.rosterImportedAt` | UTC ISO timestamp or null | Validated per-client GHL roster-import time only. |
| `sourceFreshness.caseUpdatedAt` | UTC ISO timestamp or null | Stored case update time. Assignment/staff edits may update it, so it is not a dedicated scored-at timestamp. |

Use only explicit minimal database selections. Select necessary scalar JSON paths, not complete source snapshots. A LEFT JOIN includes active clients without a case; their risk, reason, follow-up and case timestamp remain null. No scoring, reassessment, source refresh, AI, task creation, membership attachment or last-used writes occur on GET.

### Objective, privacy-safe reasons

Map only recognized canonical rule-generated reason strings consistent with the stored case values. For repeated misses, match the exact canonical sentence against its stored miss count; this is projection, not rescoring. Unknown, mismatched, legacy or custom wording uses the generic fallback. Never keyword-strip arbitrary text or ask a model to make it safe.

| Code | Fixed text |
| --- | --- |
| `CASE_RESOLVED` | Coach marked the case resolved. |
| `REPEATED_SCHEDULED_MISSES` | Repeated scheduled check-ins missed. |
| `ISOLATED_SCHEDULED_MISS` | One scheduled check-in missed; no high-risk inference. |
| `RECORDED_ENGAGEMENT` | Engagement is recorded in the existing assessment. |
| `BELOW_RISK_THRESHOLD` | Recorded outcomes do not meet the existing risk threshold. |
| `SCHEDULE_OR_DATA_UNVERIFIED` | Schedule or source coverage needs verification. |
| `HEAD_COACH_REVIEW` | Head Coach review required. |
| `DASHBOARD_REVIEW` | Review the existing dashboard assessment. |

Recognized RED reasons use `HEAD_COACH_REVIEW`, without exporting complaint details, cancellation intention, notes or corroborating private material. The feed intentionally cannot explain every RED case in detail. Do not infer a personal motive from this generic label. If no assessment exists, use null instead of any reason code.

### Allowed traffic-light/reason combinations, including nulls

Both the runtime contract and the supplied JSON Schema enforce this closed matrix. Each non-null `riskReason` must be the exact `{code, text}` pair in the fixed-text table above; arbitrary text or additional fields are invalid.

| `trafficLight` | Permitted `riskReason.code` | Is `riskReason: null` allowed? |
| --- | --- | --- |
| `GREEN` | `CASE_RESOLVED`, `ISOLATED_SCHEDULED_MISS`, `RECORDED_ENGAGEMENT`, `BELOW_RISK_THRESHOLD`, `DASHBOARD_REVIEW` | No |
| `YELLOW` | `REPEATED_SCHEDULED_MISSES`, `DASHBOARD_REVIEW` | No |
| `RED` | `HEAD_COACH_REVIEW`, `DASHBOARD_REVIEW` | No |
| `INSUFFICIENT DATA` | `SCHEDULE_OR_DATA_UNVERIFIED`, `DASHBOARD_REVIEW` | No |
| JSON `null` | None; `riskReason` must be JSON `null` | Required |

This yields 12 permitted combinations: 11 non-null light/code pairs plus the null/null pair. Everything else is rejected. In particular, `GREEN` plus `HEAD_COACH_REVIEW`, `RED` plus a repeated-miss code, any non-null light plus a null reason, and null light plus `DASHBOARD_REVIEW` are invalid. Null is an actual JSON null, not the string `"null"`, a missing field or an `UNKNOWN` light.

**Null assessment:** an active client without a case has `trafficLight`, `riskReason`, `followUpDate` and `sourceFreshness.caseUpdatedAt` all null. The client identity, coach assignment and roster freshness can still be present. Null must never be converted into GREEN, RED or a generic assessment. A stored case with a missing/unsupported traffic light is invalid and fails closed with generic `FEED_UNAVAILABLE`; it is not reassessed or converted into a no-case record.

**Generic fallback:** an existing valid non-null stored light whose reason is custom, legacy, unrecognized or inconsistent retains that light and uses `DASHBOARD_REVIEW` with the exact fixed text `Review the existing dashboard assessment.` This fallback is allowed under all four non-null lights, including RED and INSUFFICIENT DATA, but never under null. Recognized private RED reasons use `HEAD_COACH_REVIEW`; other RED wording may use `DASHBOARD_REVIEW`. Neither label reveals the private cause or authorizes action. Null or invalid stored reason does not produce a null output reason when a valid stored light exists—it uses the generic fallback.

This matrix validates the existing result projection; it does not alter risk scoring, calculate a new traffic light or add a risk trigger. Follow-up and case freshness can independently be null under non-null lights when their stored dates are absent/invalid. Date nulls are not client behavior evidence.

## 3. Freshness and coverage envelope

Every successful page contains:

- `schemaVersion`: `1`.
- `generatedAt`: UTC response-generation time, **not** source synchronization time.
- `clients`: this page's permitted rows.
- `nextCursor`: next-page cursor, or null at the end.
- `sources`: a fixed list of `ghl_roster`, `ghl_surveys`, `checkin_monitor`, `trainerize`. Each has `status`, `lastSuccessAt` and `ageSeconds`. Status is the stored `awaiting_setup`, `configured`, `healthy`, `stale` or `error`; use `unknown` if no valid record exists. Missing/invalid/future timestamps have unknown/null age rather than manufactured freshness. No descriptions, raw errors, arbitrary source entries or message queue metadata.
- `coverage`: the narrow coverage metadata below.

### Exactly four permitted sources

`sources` must contain **exactly four objects in this fixed order**: index 0 `ghl_roster`, index 1 `ghl_surveys`, index 2 `checkin_monitor`, index 3 `trainerize`. The JSON Schema declares `minItems: 4`, `maxItems: 4`, four `prefixItems` with exact source constants, and `items: false`. Fewer/more entries, reordered entries, duplicate names and unknown sources are rejected. Each object has exactly the documented fields, with no extra properties.

An unavailable source remains in its required position as an `unknown` status with null timestamp and null age; it is not omitted. A known stored error can retain `error` status with null freshness. A non-null timestamp requires a non-null nonnegative integer age; null timestamp requires null age. Schema enforces that null pairing; the producer additionally verifies timestamp validity/future dates and computes elapsed age. A consumer must not substitute response-generation time for source-success time.

### Coverage object

```text
population: "active_current_clients"
pageConsistency: "non_atomic"
checkins:
  monitoringEnabled: boolean or null
  monitoringStartedAt: UTC timestamp or null
  weeklyEnabled: boolean or null
  anchoredBiweeklyEnabled: boolean or null
  monthlyPhaseCoverage: "not_verified"
  latestRunStatus: started | succeeded | partial | failed | pending | unknown
  latestRunFinishedAt: UTC timestamp or null
  exactCoveredWindow: null
  perClientCoverageVerified: null
  coveragePercent: null
clientTracker:
  role: "reference_baseline"
  ongoingSync: false
  baselineImportedAt: UTC timestamp or null
trainerize:
  activityInformationalOnly: true
  messagesIncluded: false
```

Read these only from selected scalar settings and `checkin_monitor` run enums/timestamps. Do not parse free-text descriptions or `safeDetail` to manufacture counts, percentages, exact windows or individual completeness. The present schema does not persist all those structured coverage facts. They stay null/unknown, not 0%, 100% or an invented date range.

A `succeeded` monitor run confirms that the existing monitor passed its source-coverage gates for its actual bounded read; it does **not** confirm that every active client has a verified schedule or a complete historical record. A latest failed/partial/pending run and an earlier successful source read can coexist. Report both honestly. Missing/failed source coverage never becomes a client miss or cancellation.

Weekly and reliably anchored biweekly monitoring remain as configured. Monthly is every four weeks, but per-client phase remains unverified for automated missed-cycle detection; do not treat monthly clients as weekly, guess off weeks or infer missed cycles from missing outcomes. `monthlyPhaseCoverage: not_verified` records this existing limitation, not a new scoring rule. If that underlying scope changes later, version/review this contract.

Source `healthy` is stored operational state, not a guarantee of recent or complete client-level data. Existing dashboard display stale thresholds differ from monitor coverage gates. This feed exposes timestamps/ages without changing either. Case updated-at does not establish recent reassessment.

Use the Client JNK Tracker as its current dated **reference/baseline**, including its stored import timestamp when available. Do not export its mapping, email keys or spreadsheet identifiers. This feed does not read or continuously synchronize Google Sheets or change field precedence: GHL remains authoritative for live eligibility/deactivation, Contact Owner and contract end dates. Trainerize activity is informational and has no risk-scoring effect. Incoming message coverage is entirely outside this feed.

## 4. Pagination

```text
GET /api/exports/csm/clients?limit=100
GET /api/exports/csm/clients?limit=100&cursor=<URL-encoded cursor>
```

`limit` defaults to 100 and has a maximum of 200; invalid, repeated or array-valued parameters and unknown query keys are rejected. Use validated terminating client-ID keyset pagination, not circular reassessment pagination. Ordering and continuation compare exact bytewise internal IDs. Cursors are signed with a domain-separated HMAC and become invalid after key rotation; they are opaque and do not grant access. Treat the cursor as non-secret and use only a cursor returned by this endpoint. Never put the credential in query parameters. Deduplicate by `clientId`; stop only at `nextCursor: null`. Treat invalid/repeated cursors, failed pages and malformed envelopes as incomplete reads.

Normal roster/case updates continue between pages. Pages are not a single atomic membership snapshot. A missing client is not proof of cancellation; an incomplete or stale fetch is not proof of any client action. Do not invent historical deleted-client data or use absence to trigger an action.

## 5. Fictional example

The following is validated against the tightened implemented v1 schema, not a real response or live health check. All example people, IDs and dates are fictional. Null coverage is deliberate. `JNK_CSM_Feed_Fictional_Example.json` contains the same offline fixture. `JNK_CSM_Feed_Schema.json` uses JSON Schema 2020-12 and enforces exact source count/order, the matrix above, fixed reason code/text, null assessment dates, null ID/name for unassigned coach, and timestamp/age null consistency. No arbitrary properties are permitted at any object level. Actual age arithmetic and future-date checks are performed by the producer and should be checked by consumers where needed; schema validation alone cannot calculate freshness.

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-07T12:00:00Z",
  "clients": [
    {
      "clientId": "example-client-001",
      "clientName": "Fictional Client",
      "assignedCoach": {
        "id": "example-coach-001",
        "name": "Fictional Coach",
        "source": "GHL_CONTACT_OWNER"
      },
      "trafficLight": "YELLOW",
      "riskReason": {
        "code": "REPEATED_SCHEDULED_MISSES",
        "text": "Repeated scheduled check-ins missed."
      },
      "followUpDate": "2026-11-09T15:00:00Z",
      "sourceFreshness": {
        "rosterImportedAt": "2026-11-07T11:45:00Z",
        "caseUpdatedAt": "2026-11-07T11:50:00Z"
      }
    },
    {
      "clientId": "example-client-002",
      "clientName": "Fictional Unassessed Client",
      "assignedCoach": { "id": null, "name": null, "source": "UNASSIGNED" },
      "trafficLight": null,
      "riskReason": null,
      "followUpDate": null,
      "sourceFreshness": {
        "rosterImportedAt": "2026-11-07T11:45:00Z",
        "caseUpdatedAt": null
      }
    }
  ],
  "sources": [
    { "source": "ghl_roster", "status": "healthy", "lastSuccessAt": "2026-11-07T11:45:00Z", "ageSeconds": 900 },
    { "source": "ghl_surveys", "status": "healthy", "lastSuccessAt": "2026-11-07T11:50:00Z", "ageSeconds": 600 },
    { "source": "checkin_monitor", "status": "healthy", "lastSuccessAt": "2026-11-07T11:50:00Z", "ageSeconds": 600 },
    { "source": "trainerize", "status": "unknown", "lastSuccessAt": null, "ageSeconds": null }
  ],
  "coverage": {
    "population": "active_current_clients",
    "pageConsistency": "non_atomic",
    "checkins": {
      "monitoringEnabled": true,
      "monitoringStartedAt": "2026-10-30T12:00:00Z",
      "weeklyEnabled": true,
      "anchoredBiweeklyEnabled": true,
      "monthlyPhaseCoverage": "not_verified",
      "latestRunStatus": "succeeded",
      "latestRunFinishedAt": "2026-11-07T11:50:00Z",
      "exactCoveredWindow": null,
      "perClientCoverageVerified": null,
      "coveragePercent": null
    },
    "clientTracker": {
      "role": "reference_baseline",
      "ongoingSync": false,
      "baselineImportedAt": null
    },
    "trainerize": { "activityInformationalOnly": true, "messagesIncluded": false }
  },
  "nextCursor": null
}
```

## 6. Errors and security behavior

| HTTP | Code | Consumer response |
| --- | --- | --- |
| 200 | — | Validate schema/version, then process permitted rows privately. Empty clients is possible; not proof of a cancellation. |
| 400 | `INVALID_REQUEST` | Fix limit/cursor; do not skip the page or infer client outcomes. |
| 401 | `UNAUTHORIZED` | Stop. Correct credential through protected settings, not chat. No login/alternate-token fallback. |
| 405 | `METHOD_NOT_ALLOWED` | Use GET only. |
| 429 | `RATE_LIMITED` | Respect `Retry-After` if provided and use bounded backoff. |
| 503 | `FEED_UNAVAILABLE` | Disabled, missing configuration or temporary unavailability. Retry only bounded transient cases after activation; do not infer fresh data. |

Errors contain a fixed code/generic message only, never request headers, cursor contents, database exception text, names or source payloads. Set `Cache-Control: private, no-store` on all responses and relevant authorization variation. No static/public export, token-accepting browser redirects or write methods. Apply bounded work/throttling; per-instance limits are not advertised as a global distributed guarantee.

Implemented per-process bounds are 30 accepted authenticated reads per rolling 60 seconds and two reads in flight. Rate-limit responses provide `Retry-After: 60`. Client query fetches at most `limit + 1` selected rows; source/settings/run reads are also bounded. These are not distributed limits or a guarantee about provider latency. HTTPS is required at the public ingress; application-internal HTTP is not taken as authority to forward credentials elsewhere. The exact GET path and a single correctly formed `Authorization: Bearer` header are required; cookies or other provider credentials do not substitute.

Exclude this route's request/response bodies from Preview diagnostics before any browser test. Keep credential-header redaction. Do not log raw result bodies, named client rows or keys. Replacing/disabling the key affects only this feed and requires confirmation of actual runtime reload/deployment before claiming revocation.

## 7. Grok Bot setup after approved activation

1. Keep Manus as the producer. Grok is the consumer of this feed, not a replacement website or integration operator.
2. Implementation, checks and disabled publication are complete. Grok must build/test its consumer offline. Wait for separate explicit activation and protected key setup; confirm the final URL/contract before connection. Do not request duplicate publication approval.
3. Supply `JNK_CSM_EXPORT_READ_KEY` through protected secret storage on both sides. The app and bot share this one dedicated credential only.
4. Use a server-side HTTPS client that reads the secret from protected runtime configuration, rejects redirects to other origins, validates JSON/contract and follows bounded pagination. Never forward the credential to another endpoint.
5. Preserve the stored traffic light. Present source ages and unknown coverage clearly. Use case follow-up dates only as labelled stored dates, not permission to send or schedule anything.
6. Any recurring bot fetch, further AI processing, persistent storage or sharing requires its own owner-reviewed scope. No such automation is created by this documentation. Operational displays containing names/status remain private to the authorized user.

Never fetch private messages, survey answers, Insights, restricted reports, notes, drafts, contact details or raw source records. Do not use a Head Coach login as a fallback. No client outreach, GHL workflow/tag changes, program changes, payments, cancellation/membership actions, rescoring or inferred personal circumstances are authorized.

## 8. Review and delivery status

Producer implementation, isolated synthetic tests, type checking, production build and disabled publication are complete. Release `2f5411d0da863708c8e82c0601686cbda2b6a1ed` was confirmed serving on 9 November 2026 using public metadata and the fixed disabled GET response/private-no-store protection. No live database/client export, Grok call, new CSM credential, native job, enabled access or authenticated connectivity has been performed or claimed. The accompanying maintainer confirmations record tests, release identity and disabled-only checks. Grok's consumer build/tests and separate explicit activation/protected-key setup approval remain before connection. Existing source integrations, risk rules and permissions remain unchanged.
