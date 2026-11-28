# JNK CSM feed — published, still disabled

**Maintainer release confirmation — 9 November 2026**

The owner-approved disabled publication is complete. No further approval to publish this same version is needed.

| Item | Confirmed result |
| --- | --- |
| Website | https://jnkcare-kthpgain.manus.space |
| Live released commit | `2f5411d0da863708c8e82c0601686cbda2b6a1ed` |
| Platform publication time | 8 November 2026, 17:07:41 UTC |
| Verification date | 9 November 2026 |
| Feed path | `/api/exports/csm/clients` |
| Feed access | Disabled/unavailable; no dedicated CSM read key configured |
| Unauthenticated GET | HTTP 503; exact fixed `FEED_UNAVAILABLE` response, no client data |
| Response privacy | `Cache-Control: private, no-store`; no browser CORS access header |
| POST and OPTIONS | HTTP 405; exact fixed `METHOD_NOT_ALLOWED` response; `Allow: GET` |
| Grok connection | Not connected or tested |
| New feed alerts/routines | None created |

The platform infrastructure reports successful deployment of the exact SHA above. An independent POST to the public domain's `/__system__/metadata` confirms the same live SHA and publication time. The publication task's earlier completion notification was interrupted, but these current production observations establish that the release succeeded; the maintainer did not submit a duplicate publication.

The subsequent checks used **no Authorization header, staff session, provider credential or CSM key**. Only version metadata and fixed error outcomes were recorded in `JNK_CSM_Disabled_Release_Verification.json`. No real client rows were exported, printed or used in testing. Disabled checks do not prove live MySQL query execution, source completeness, authenticated data visibility or successful Grok operation.

## Tested producer contract

The released code passed 434 application tests in 28 files, including 79 original feed tests and 92 schema-refinement tests; TypeScript and the production build passed. A separate JSON Schema 2020-12 engine passed 116 fictional cases. The strict schema requires exactly four permitted sources in order, accepts exactly 12 of the 45 traffic-light/reason combinations, and preserves null and generic-fallback semantics. Independent whole-feed and targeted schema reviews found no material issues.

Existing scoring, permissions, GHL reminders/workflows, Trainerize integrations and native jobs were not changed by this release. Client Tracker remains its current reference/baseline source. Private survey answers/messages/reports/notes/drafts are outside the feed. Nothing in this confirmation authorizes outreach, rescoring, program/payment/membership changes or further sharing.

## What Grok should do next

Grok Bot should build and test its consumer **offline using the supplied fictional fixture and schema**, then give the owner a truthful consumer test confirmation. The producer's successful release does not mean the consumer is built, tested or connected.

After that, the owner must separately approve protected key setup and activation. Only the new dedicated CSM read credential may be entered through protected settings on Manus and Grok; it must never be pasted into chat, prompts, source, logs or screenshots. Provider/platform keys and Head Coach login are not substitutes. A later approved bounded connection check must verify authentication and the minimal response before claiming successful connectivity. Recurring fetching, alerts and additional processing/storage/sharing require their own approved scope.

**Current state: published and verified, still disabled. No CSM key setup, activation, real client-data read, Grok connection or new alerting is complete.**
