# JNK GHL retention event contract

`POST /api/integrations/ghl/events` accepts only authenticated, bounded JSON events from the approved GHL location `sTATGdVMRKSG0iclq2nb`.

## Authentication

Send `Authorization: Bearer <secret>`. The receiver accepts either the protected runtime `JNK_WEBHOOK_SECRET` or one active application-managed key. Application-managed keys are provisioned only by an authenticated Head Coach, returned once, and stored only as a SHA-256 digest. A request is rejected with `503 webhook_not_configured` when neither key type exists, or `401 unauthorized` when its Bearer token is invalid. Raw keys are never returned by dashboard queries, written to files, or logged.

## Required base payload

```json
{
  "source": "ghl",
  "eventType": "client_updated | cycle_opened | checkin_completed | checkin_missed",
  "eventId": "optional stable source event ID",
  "locationId": "sTATGdVMRKSG0iclq2nb",
  "contactId": "reliable GHL contact ID",
  "clientName": "optional current display name",
  "clientEmail": "optional email",
  "coachId": "approved app membership coach ID",
  "coachName": "optional source label",
  "cadence": "weekly | biweekly | monthly",
  "eligibility": "active | paused | cancelled | completed | unknown",
  "occurredAt": "2026-10-29T05:00:00.000Z"
}
```

All string fields are length bounded. `coachId`, cadence, and explicit eligibility are required because the receiver never guesses staff scope or active status. A source coach ID must match an approved, non-pending app membership. `paused`, `cancelled`, and `completed` clients cannot gain a new result outcome.

## Event-specific fields

### `client_updated`

Use this to establish/reconcile source identity, staff assignment, cadence, and eligibility. It does not create a missed cycle or infer a due date.

### `cycle_opened`

Add `cycleId` (recommended), actual `dueAt`, optional actual `openedAt`, and optional `surveyId`. `dueAt` must be the verified workflow schedule timestamp—never a guessed midnight, temporary tag timestamp, or inferred calendar date. Monthly schedule events may be stored, but monthly result mapping is not enabled until separately verified.

### `checkin_completed` and `checkin_missed`

Add a reliable `cycleId` or actual `dueAt`; if an event supplies only a new `cycleId`, that cycle must already be known with a verified due date. Result events require an approved survey mapping:

| Approved survey family ID |
| --- |
| `sbZ92lskISzzgIpTNBAs` |
| `6ZP86gKH2fzZ1K1ijBHM` |
| `LCAGRctakc2OvaUUhXm1` |

The survey family is an allowlist, not cadence evidence. `cadence` must come
from the verified current-client schedule. A monthly client may use an existing
approved form family, but monthly result ingestion remains disabled until the
actual current monthly send mapping is explicitly verified and configured.

For a real completed submission, include `submittedAt` as its actual timestamp. If a source branch only observes temporary tag presence, use `"observation":"tag_presence"` and `"submissionTimestampKnown":false`; the stored completion timestamp remains unknown. A completion after an existing missed cycle is stored as `late`, preserving the miss history. A completed/late outcome can never be replaced by a later miss event.

## Idempotency and data quality

The receiver stores immutable source events and deduplicates both a supplied `eventId` and `source + eventType + contact + cycle` semantic key. A missed outcome is applied once per cycle; retrying it cannot create more cases or follow-up tasks. The client has one current case and task stages have unique case/stage keys.

Untrusted, conflicting, missing-schedule, mismatched-cadence, unmapped-survey, inactive-client, or unknown-coach events are rejected as data-quality errors and update source health. They never become a client miss or risk signal. Tag removal is not an event type and is never treated as a miss.

## Operational boundaries

The endpoint creates only durable history, current assessment updates, and in-app follow-up recommendations. It does not change GHL workflows, tags, reminders, client fields, training, billing, or send any message. Wire a deployed endpoint only after this contract and Bearer authentication are tested.
