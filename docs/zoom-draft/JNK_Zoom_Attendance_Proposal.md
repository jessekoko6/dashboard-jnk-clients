# JNK group-call attendance — proposal for approval

**10 November 2026. Proposal and fictional contract only; no Zoom ingestion, attendance scoring, new job, live feed change or deployment.**

Start with a Head Coach-only attendance view and a separately versioned, optional Zoom extension for the CSM consumer. Preserve the existing risk score. The owner must approve the final thresholds and eligibility rules before attendance affects any score, and Grok must test the new contract offline before it is deployed.

## Which calls and clients count

Use only the client group-call meeting IDs/series and hosts the owner explicitly identifies. Do not include sales calls, one-to-one sessions, staff meetings, unrelated workshops, or every meeting in the connected account. Count actual completed meeting **instances**, once per Zoom UUID, rather than repeatedly querying a recurring numeric ID: Zoom's report endpoint otherwise returns only the latest occurrence.[1]

**Owner clarification, 10 November:** every client group call is offered to every active client, but clients cannot necessarily make every live time. Apply this all-active-client offer policy to the approved group-call series; no separate cohort list is needed. “Offered” is not a claim that the client was personally able or willing to attend. Keep known work/timezone/access constraints and possible replay participation in human review context, not inferred disengagement. Attendance stays informational until the final fairness/scoring policy is approved.

Use a trailing 28-day interval ending at the calculation time, with UTC timestamps and a clearly labelled local display timezone. Include only calls actually offered to that client during a verified eligible membership period. Exclude cancelled sessions, future sessions, pre-enrollment dates and verified paused/ineligible periods. Deduplicate reconnects, devices and participant rows so one client earns at most one attendance per offered call.

The existing GHL eligibility and current-client rules stay authoritative. Use Client JNK Tracker as a reference for enrollment/program/coach/date context; it is not a new ongoing sync or automatic replacement for GHL. Where enrollment, invitation access or historical pause dates cannot be verified, the denominator is unknown—do not invent a full four-call opportunity from today's current-client tag. This may mean the first historical window is insufficient until eligibility is verified.

Recommended protection: exclude each client's first 14 days after a verified enrollment date from the scoring denominator, and apply no attendance color while they remain in that onboarding period. Require at least two eligible offered calls before any candidate attendance color. These are proposed fairness rules, not existing scoring changes. The dashboard label should say “eligible calls attended / offered in the last 28 days”; the documentation must explain that onboarding-exempt calls are not counted against the client.

## Email verification and unknown attendance

Match only Zoom `user_email` to one active GHL client email, allowing trim/lowercase normalization but no display-name matching, fuzzy matching, plus-tag removal or guessed identity. Ambiguous duplicate client emails, blank Zoom emails and different-email joins are **unverified**, never automatically absent. Do not retrieve unrelated meeting summaries, chat, notes, transcripts, recordings or survey content.

Zoom explicitly withholds some guest email addresses. The report can contain an empty `user_email` even when somebody attended.[2] A list of known matches is therefore proof of attendance for those matches, not proof that every other client was absent. To score nonattendance, verify the client's reportable Zoom identity and that the report is complete enough to establish their outcome. If unverified guest/different-email records might belong to that client, absence remains unknown. An earlier matching attendance can verify a positive identity, but it does not prove all later unidentified joins belong to other people. Never apply a zero solely because an email was not found.

Count admitted `in_meeting` participation, not waiting-room-only attempts; Zoom's report distinguishes these states.[1] Keep waiting-room-only attempts as a coverage/access review issue, not disengagement. No minimum duration rule is proposed here beyond an actual admitted participant record: joining a short call is still participation. A minimum-time rule would require separate approval.

Fetch every page for an approved meeting instance before treating its report as complete. A permission error, missing report, pagination failure or unknown participant identity is data uncertainty. The report API requires Pro-or-higher and reporting permissions; host-only meetings do not return through this endpoint's normal two-or-more-participant report.[1] Such cases stay unknown unless the allowed source later supports an independently verified report—never reinterpret an unavailable report as zero attendees.

## Recommended threshold preview — not active scoring

Your pasted suggestions contain two different rules for zero attendance: RED on its own, and YELLOW on its own. I recommend the second, so clients who prefer replays or do not like live calls are not automatically labelled high risk.

For clients past the onboarding grace, with at least two eligible calls, a verified identity/denominator and complete report coverage, preview these rules:

1. **YELLOW first, for recency:** the last two consecutive eligible calls are both verified misses, even if the overall attendance share is at least one half.
2. **GREEN otherwise:** verified live attendance is at least one half of eligible offered calls.
3. **YELLOW otherwise:** attended some but fewer than one half, or no eligible live calls were attended in the verified window. Zero attendance alone never produces RED.

The recency-first rule needs your approval: for example, somebody who attended two of four calls but missed the latest two would preview YELLOW, not GREEN. If you prefer a ratio-only color, keep that client GREEN and display the two-missed-call pattern as a separate review badge instead. Nothing is decided silently.

**Not scored / insufficient data:** first-14-day onboarding, unverifiable enrollment/access/identity, no eligible calls, fewer than two eligible calls, incomplete or unavailable Zoom reports. Show known positive matches as a labelled lower bound where appropriate, but keep the ratio and proposed color null when the denominator or missed outcomes cannot be verified. Do not omit missing calls from the denominator to make attendance look better.

**RED:** no standalone attendance RED is included in this draft. Existing RED rules and existing GREEN/YELLOW/RED/INSUFFICIENT DATA values remain untouched. A future combined rule could recommend Head Coach review where zero verified attendance accompanies repeated verified scheduled check-in misses and unresolved concerns; its exact conditions must be approved separately. A single missed check-in is not currently high risk. “No Trainerize activity” remains informational and cannot be silently turned into a new warning/scoring input.

Replay watching is **not verified or tracked** in this project. This draft neither gives unverified replay credit nor claims that nonattendance means no engagement. If replay verification is wanted, its source, identity method and privacy scope need their own approval; no recording-content retrieval is included here.

## Dashboard and source design

The proposed Head Coach attendance section shows each client's current assigned coach, eligible calls attended/offered, window dates, verified/unknown coverage, last successful sync and the clearly labelled unapproved candidate color. It does not overwrite the stored overall traffic light, reopen/rescore cases, schedule follow-ups or send messages. Its recommended action is human review of access/identity/context, not automatic outreach.

If approved for implementation, use focused server modules for the Zoom report adapter, unique meeting-instance ledger, per-client attendance facts and safe projection. Persist only the approved instance identifiers/times, report completeness, internal client match and minimal admitted-attendance outcome. Match raw email in memory against the existing active roster; do not put raw reports, participant display names, external emails, IPs, locations or durations into the feed/logs. Preserve explicit unknown outcomes and deduplicate by account + instance UUID + internal client.

A production unattended sync would belong to the existing app's native scheduler, not recurring Grok reads or a sandbox loop. Its credentials, frequency, bounded API/page retry behavior and source freshness thresholds require approval once reporting access is confirmed. No new schedule, Zoom settings change, registration requirement or credential request is being created by this proposal.

## Preserve the live CSM consumer

The live **v1** feed requires exactly four ordered sources. Adding a fifth source in place would break that contract. Keep `GET /api/exports/csm/clients` and the original v1 schema unchanged.

The draft **v2** contract uses the future, undeployed `GET /api/exports/csm/v2/clients`. It retains all v1 identity, risk, follow-up and privacy rules. It accepts exactly the original four ordered sources, with an optional fifth source named `zoom`. If Zoom is included but unavailable, include its unknown-status placeholder and per-client null/insufficient-data projection; do not silently drop it. The fifth source never permits arbitrary additional sources.

When `zoom` is present, every client includes `zoomAttendance`. When it is absent, every client omits that optional object. Its only additional fields are window dates, safe eligible/verified counts, nullable share/recency result, identity/coverage/eligibility enums, freshness and closed reason codes. `scoringApplied` and `thresholdsApproved` are false in this preview; proposed colors never replace the existing overall traffic light. No email, raw Zoom meeting ID/UUID, guest identity, meeting topic, recording data, notes or free text is exported.

The existing dedicated credential is currently scoped to the v1 endpoint. Extending it to the v2 route requires explicit release/access approval and server-side route isolation; approval to test a fictional contract is not permission to make another real client read. Use private/no-store, no browser CORS, shared bounded rate/concurrency guards, strict schema and diagnostic exclusions. Existing authentication, provider secrets, source integrations and native jobs stay unchanged.

## Access still needs confirmation

Zoom OAuth authentication is confirmed: the connector reports authenticated with a stored token. Its search-capability check nevertheless failed with `agentic_search:read:search`; no account participant-report access was established. The meeting-assets tool also requires an owner-provided meeting ID and returns broader content than the narrow report scope. Neither sign-in nor that asset tool is proof of complete participant-report access. No participant reports or real attendee emails were retrieved. Do not export the connector token or assume it is automatically available to a production worker; establish an approved reporting transport with protected credentials if needed.

Before live implementation, please provide the client group-call recurring meeting links/IDs and relevant hosts, and identify the timezone used for their schedule. The owner has confirmed the all-active-client offer policy, so no further cohort question is needed. We still need verified historical active membership, Zoom participant-report permission and a method for reportable guest email identity. Zoom permissions depend on license/host/admin/report access, not merely having a connected workspace.[3]

The safe immediate approval is **measurement-only build** with scoring still off and v1 unchanged. Threshold activation, source credential/setup changes, native syncing, v2 publication and broader consumer reads come only after their exact scope is reviewed. Grok can test the draft schema and fictional fixture offline now; nothing in that package is an implemented or live Zoom endpoint.

## References

[1]: https://developers.zoom.us/docs/api/meetings/ "Zoom Meetings API, past meeting instances and participant reports"
[2]: https://developers.zoom.us/changelog/platform/zoom-api-email-address-display-rules/ "Zoom API guest email address display rules"
[3]: https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0073594 "Zoom meeting and webinar history report permissions and attendance details"
