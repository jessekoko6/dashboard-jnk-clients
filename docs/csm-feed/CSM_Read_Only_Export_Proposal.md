# Proposed CSM bot read-only export

**Status: build-only scope approved; local implementation tested; deployment and access still awaiting review.** Manus continues to host and operate JNK Client Care. Local endpoint code exists, but no deployment, credential or live bot access has been created or enabled.

Updated 8 November 2026 after the owner approved build/test only. `JNK_CSM_Feed_Documentation.md` now matches the local JSON contract, fixed reason vocabulary, pagination and error behavior. The accompanying maintainer test confirmation states the validation scope and remaining release gates; none of these documents claims the feed is live.

## Proposed behavior

Add one server-to-server JSON endpoint: `GET /api/exports/csm/clients`. It reads the existing dashboard database only; it does not refresh sources, invoke AI, reassess risk, update access records or create work. The CSM bot receives this limited view rather than a Head Coach login or any Manus, GHL or Trainerize credential.

Return every imported active/current client that passes the existing GHL-authoritative active-work predicate: active eligibility with no explicitly false GHL roster-presence marker. Apply this before pagination. Exclude paused, cancelled, completed, unknown-eligibility and confirmed roster-absent clients. Preserve the current legacy/null marker behavior rather than introducing a new deactivation rule. Start from clients and LEFT JOIN the single existing case so active clients without a case are not silently omitted.

## Exact permitted content

Each client row contains only:

- `clientId`: the existing internal dashboard ID, not a GHL contact ID or Trainerize user ID.
- `clientName`: the existing dashboard display name.
- `assignedCoach`: internal coach ID and safe assignment label from the current client assignment and active source-owner mapping. Include an assignment-origin enum to label a dated tracker/custom-field fallback. Missing/invalid assignment is explicitly unassigned; the Head Coach-only bucket is not presented as a person. Owner mappings do not grant staff login access.
- `trafficLight`: the existing stored `GREEN`, `YELLOW`, `RED` or `INSUFFICIENT DATA` value, unchanged. An active client without a stored case returns `null`; never assume GREEN or calculate a new assessment.
- `riskReason`: a closed reason code and fixed safe sentence. Match only recognized canonical rule-generated reasons, including the exact repeated-miss sentence consistent with its stored count. Repeated misses can become “Repeated scheduled check-ins missed.” A recognized serious-concern RED reason becomes only “Head Coach review required,” without disclosing complaint or cancellation detail. Unknown/custom/legacy wording becomes “Review the existing dashboard assessment.” Never return the original unrestricted reason text, sanitize it by keyword stripping or summarize it with AI. With no stored case, this field is null.
- `followUpDate`: the existing case `followUpDue`, in UTC ISO format or null. This is explicitly the **stored case follow-up date**, not necessarily the next open task deadline, an instruction to contact the client or permission to create/reschedule work. Completed/cancelled task state is not inferred from this field. A separate next-open-task-date feature is outside this proposal.
- `sourceFreshness`: the validated per-client `rosterImportedAt` timestamp and stored `caseUpdatedAt`, or null when unavailable. Extract only those approved JSON values; do not select or return the complete source snapshot. Case updated-at can also reflect assignment/staff edits and is not represented as a dedicated assessment timestamp.

The response envelope adds `schemaVersion`, `generatedAt`, `nextCursor`, and global `sources`. The closed source list is GHL roster, approved survey metadata, check-in monitor and informational Trainerize activity. For each, return only its fixed source label, stored status enum, last-success timestamp and elapsed age when valid. Missing rows/timestamps stay unknown/null. Do not return descriptions, errors, sync details, queue/message statistics, provider identifiers or arbitrary source rows. Stored “healthy” status is not a promise that data is current; expose timestamps honestly without changing existing stale thresholds or scoring. Trainerize activity freshness is informational, not a scoring input. The Client Tracker remains a reference/one-time baseline, not a newly activated recurring sync.

The additional `coverage` object may return only selected monitoring flags/baseline timestamp, latest check-in-monitor run status/finished-at, and tracker reference-baseline import timestamp. No mapping, email keys, spreadsheet identifiers, free-text descriptions/errors or safeDetail are selected or returned. Labels explicitly describe active-current population, non-atomic pagination, every-four-week monthly phase not verified, tracker reference-only/no ongoing sync, and Trainerize activity informational/messages excluded. Exact historical read windows, per-client completeness and percentages are not persisted as structured evidence and remain null/unknown. A successful bounded monitor run does not prove complete history or a verified schedule for every active client.

## Explicit exclusions

Never query or export private survey responses, Insights evidence/themes, Trainerize message text/receipts, case evidence, intervention notes, confirmed intention text, barriers, drafts, suggested messages, recommendations, email, phone, raw source IDs, profile links, source snapshots, error text, credentials or session data. Do not reuse the full dashboard case or source-health DTO and then remove fields: make narrow database selections and a strict output allowlist from the outset. Client and coach names are the only intentionally permitted human-readable identifying labels.

## Dedicated protection

Use a new independently generated high-entropy `JNK_CSM_EXPORT_READ_KEY`, entered only through the registered protected secret-input surface and stored privately by the CSM bot as well. No raw credential in chat, source, files, screenshots, logs, public runtime configuration or query strings. Authenticate a single `Authorization: Bearer` header with a timing-safe digest comparison. Existing staff, cron, webhook and provider tokens are not accepted as substitutes and are not shared with the bot.

Scope the credential to this exact GET endpoint only. It must not produce a staff identity or authorize dashboard APIs, Insights, private reports, messages, mutations, source sync, scoring or job activation. Do not use existing auth helpers that bootstrap memberships, update last sign-in or last-used records, or call OAuth/source services. Authentication/enablement checks precede database access.

`JNK_CSM_EXPORT_ENABLED` is false unless explicitly enabled after approval; missing/invalid credential or disabled export fails closed with generic errors and no client data. An authenticated GET performs SELECTs only. Key rotation or disabling affects this export alone; actual deployment/runtime reload must be confirmed before claiming revocation took effect. No new database table/migration or recurring job is needed.

Use HTTPS, `Cache-Control: private, no-store` and relevant authorization variation on all outcomes. GET only; reject other methods. No public downloadable/static export, cross-origin browser access or automatic push to the bot. Bound page size to 100 by default and 200 maximum, with validated client-ID keyset pagination and a terminating cursor; do not reuse the circular reassessment cursor. Existing roster updates may occur between pages, so the bot must deduplicate by internal client ID and must not treat one paginated read as an atomic permanent membership snapshot.

Add bounded concurrency/throttling and generic errors without claiming a per-instance limiter is platform-wide. Exclude this route's request and response bodies from Preview diagnostics before any browser test. Existing authentication-header redaction stays intact. Logs may contain generic status and operational counts only, never client rows, credentials or private content.

## Additive implementation structure

After approval, add a small `server/retention/csmExport.ts` route/query/auth module with a dedicated contract/projection test file. Register it in the Express entry without changing existing staff/tRPC authorization, integrations or scheduled callbacks. Add only the export-specific environment reads, safe reason mapping and diagnostic body exclusion needed for this feature. Reuse existing style and architecture; no dashboard redesign, source fetching, scoring edits, database migration or bot automation is part of the change.

Keep GHL authoritative for eligibility/deactivation, Contact Owner and contract end dates. Preserve current owner fallback labels and Client Tracker reference data without scheduling a sheet sync. Preserve weekly and reliably anchored biweekly monitoring and every-four-week monthly semantics, including no inferred misses for unknown phase. GHL reminders, tags, timing, Trainerize message verification, source jobs, manual-only outreach and existing role boundaries remain unchanged.

## Approval and release sequence

First approve this scope for **build and synthetic validation only**. Update TODO after approval, implement locally, and test gate-before-query behavior, GET-only protection, narrow projection, active-predicate parity, null-case handling, reason mapping/fallback, assignment provenance, timestamps, terminating pagination, diagnostic exclusions and zero data writes/source calls. Run the affected checks and existing typecheck/build; use synthetic fixtures rather than export real client records to chat or files.

Present the result and remaining activation steps for owner review. Do not push a publication-triggering checkpoint, deploy, declare/request the credential, enable the export or configure a bot connection until those steps are explicitly approved. The dedicated credential will be supplied through protected secret entry at the approved setup stage, not in chat. Any later bot scheduling, storing, further sharing, AI processing or outreach is a separate scope and is not authorized by this endpoint proposal.
