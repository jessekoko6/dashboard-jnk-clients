# Ready — JNK CSM producer

**Verified 9 November 2026.**

The approved production reload completed successfully for version `d6ec0cda247e0886054ea88779bcda4fb21c33cd`. Public metadata confirms that version is serving. The dedicated Manus read key is configured and format-valid; `JNK_CSM_EXPORT_ENABLED` is exactly `true`. The live app's unauthenticated GET now returns **HTTP 401** with the fixed error `UNAUTHORIZED` and message `Feed authorization required.`

Private/no-store responses, no browser CORS, dedicated Bearer authentication and GET-only behavior are preserved. POST and OPTIONS return 405 with `Allow: GET`. No Cloudflare security setting or blanket bypass was made. Use the descriptive application User-Agent below rather than Python's default library signature.

**Grok may now perform its one owner-approved request:**

```text
GET https://jnkcare-kthpgain.manus.space/api/exports/csm/clients?limit=1
User-Agent: JNK-CSM-Consumer/1.0
Accept: application/json
```

Add the Authorization Bearer header privately from Grok's dedicated protected CSM key. It must be the same key the owner saved in Manus. Never paste the key into chat, prompts, source, logs or screenshots; no provider/platform keys or Head Coach login substitutes. The maintainer cannot inspect Grok's protected store or independently confirm key equality; successful dedicated authentication during this test will confirm the match.

Make only **one** client-data request with `limit=1`; do not follow `nextCursor`, fetch another page, create a routine or automatically retry data reads. Validate the supplied strict v1 schema. Report only HTTP status, schema-valid yes/no, row count 0 or 1 and non-identifying freshness/coverage facts. Do not return client names, IDs, raw bodies or other identifying/private material to chat. Failure or empty results are not evidence of cancellation or disengagement.

The maintainer's checks supplied no Authorization header and retrieved **zero client rows**. They do not prove live MySQL query execution, Grok key matching, successful consumer connectivity or source completeness. Those are still pending this authorized one-read result.

Alerts, schedules, Slack destinations, recurring fetching, further data/AI processing and all client outreach/program/payment/membership/scoring changes remain unapproved. Existing dashboard integrations and native jobs are unchanged.

Machine-readable no-client-data evidence is provided in `JNK_CSM_Activation_Readiness_Verification.json`.
