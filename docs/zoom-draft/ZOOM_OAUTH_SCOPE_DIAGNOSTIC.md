# Zoom OAuth scope mismatch — source access blocked

As of 20 November 2026, the saved dedicated reporting app UI and the protected runtime OAuth response do not agree. Attendance access stays blocked until authentication confirms exactly the two approved read scopes. No Zoom instance or participant-report request has been made.

## Observed metadata

The protected Zoom values were saved in configuration revision 6, with each Zoom value at revision 1 in all environments. This confirms storage, not their association with the intended app.

The first bounded auth-only attempt returned HTTP 200 but stopped at `scopes_unverifiable`. Its default empty granted list, full missing list and false unexpected-scope flag were not established facts because parsing had not succeeded. A diagnostic-only correction should leave these fields null until valid bounded parsing succeeds, without increasing any limit or weakening exact-scope enforcement.

A separate one-request, metadata-only OAuth diagnostic confirmed HTTP 200, an access-token field, Bearer type, positive integer expiry and no provider-error field. The explicit `scope` field was a syntactically valid 16,354-character string containing 475 distinct tokens; 474 were outside the approved two, not all required scopes were present, and exact equality was false. This is a permission mismatch, not merely an overly small parser cap. No token, credentials, unexpected scope names or raw provider strings were output or stored. There were zero source GETs.

The dedicated app management reference is `c5TjUvqPSjG-L6IAasY-lQ`, named **JNK Client Care - Zoom Attendance**. Its UI was previously saved, reloaded and verified to contain only the following required scopes, then activated:

- `meeting:read:list_past_instances:admin`
- `report:read:list_meeting_participants:admin`

The cause is not established. Investigate safe scope, Information and Activation/version controls first; do not assume incorrect user entry. Never inspect private Credentials or Feature verification-token fields with screenshot or HTML-extraction tools. Do not deactivate, replace or modify any other app. If safe inspection establishes no pending configuration update, the next owner-private step is recopying this same app's provider credentials through a protected replacement card, without retrieving current stored values for prefill.

## Official findings

Zoom's Server-to-Server OAuth guide states that a successful token response includes the scopes chosen in the app settings. The account_credentials token lasts approximately one hour, has no refresh token, and stops working on app deactivation. Request only the permissions needed for this service. [1]

The creation guide describes saving scopes and Activation, with required role permissions. It does not establish that this particular app needs a pending Submit Updates action; inspect the actual safe UI before applying any change. Changes to an app owner's role can affect scopes, but there is no evidence that a role change caused this mismatch. [2]

A January–February 2025 developer-forum thread reports an S2S token containing scopes that differed from the selected app scopes. Zoom staff suggested removing/readding scopes, but the reporter said that did not resolve it and Zoom opened a support ticket. This shows a provider-side issue is possible; it is not proof of this task's cause or authorization to cycle scopes or deactivate the app. [3]

## Unchanged gates

Do not enlarge verifier caps, decode JWTs, accept broad scopes or make report calls as a workaround. No new OAuth attempt until a meaningful app or protected-credential correction is verified. After exact two-scope authentication, the approved probe is limited to one allowlisted series' latest ended instance in the trailing 28 days and at most three participant pages of 100 rows, with aggregate-only output. Missing reports or matchable emails remain unknown, never absent.

No attendance ingestion, client matching, schedule, scoring change, deployment, CSM v1 expansion, v2 release/access extension, additional consumer read, alert or outreach is authorized by this diagnostic work. GHL, Trainerize, current jobs and the reference-only Client Tracker remain unchanged.

## References

[1]: https://developers.zoom.us/docs/internal-apps/s2s-oauth/ "Zoom Server-to-Server OAuth"
[2]: https://developers.zoom.us/docs/internal-apps/create/ "Create a Server-to-Server OAuth app"
[3]: https://devforum.zoom.us/t/server-to-server-oauth-access-token-contains-wrong-scopes/125600 "Zoom forum: Server-to-Server OAuth Access Token contains wrong scopes"

## Safe UI follow-up — 20 November 2026

Normal direct navigation reached the intended reporting app. Its scope table still contains exactly the two approved grants, both optional:false. A reusable Submit Updates button exists in the DOM but is hidden; there is no visible pending-update dialog or version control on that page. Hidden controls are not permission to submit anything and were not clicked.

The settled Activation page now reports missing Developer contact email, rather than confirming the earlier activated state. Safe Information inspection shows the approved app name, attendance-only description, company and contact name unchanged, but contactEmail blank. This contradicts the earlier saved-email/activation observation; cause is unknown. Restore only the already approved jnkcoachingsystems@gmail.com through normal visible controls, then independently verify saved contact, exact scopes and actual Activation state. Do not infer that this defect explains the runtime token's broad scopes, and do not repeat auth until a meaningful setup correction is verified.

Diagnostic-only verifier correction completed: unknown granted_allowed_scopes, missing_required_scopes and unexpected_scope_present now remain null until bounded valid parsing. The exact-scope gate and all transport/parser/source limits are unchanged. Synthetic self-tests passed 27 groups with zero failures, no live environment/network/database access and no output files in the test path. This is not a new live auth/report result.

Final safe Information reload confirms the approved app name, company, contact name and developer email all match. Normal email autosave settled, and a fresh Activation navigation now states “Your app is activated on the account” and exposes Deactivate your app. No Activate/Deactivate/Submit Updates control was clicked in this follow-up. The contact defect was corrected under existing contact approval; the broad runtime-token cause remains unproven. No visible pending update or active-version control was found on safe Scopes/Activation. Once final exact two-scope reload is checked, request owner-private recopy of Account ID, Client ID and Client Secret from this same reporting app into a replacement protected card. Never retrieve values for prefill or claim the old entry was wrong. Authentication will be attempted only after completed replacement/synchronization, without source reads unless the exact-scope gate passes.

## Owner-requested auth-only retry — 20 November 2026, 16:39 Eastern

Owner said “try now im not sure what to do.” A fresh GET config still reports revision6, each Zoom declaration revision1/all scope and runtime_sync:noop; no completed replacement is evidenced. Under the user's explicit retry request, one bounded auth-only attempt was made using those existing saved values after the earlier meaningful, persisted developer-contact correction and verified activated/two-scope UI state. This is a narrow exception to the planned replacement-first order, not a bypass of the exact-scope gate or permission for report reads.

Result: HTTP200/scopes_unverifiable, exit2. Updated granted_allowed_scopes, missing_required_scopes and unexpected_scope_present correctly remain null because bounded parsing did not establish them. No token accepted, zero instance/report GETs, attendance not performed. The earlier 475-token/474-unexpected metadata remains previous diagnostic evidence; this retry did not recompute those counts or reveal provider scope strings. No further identical auth attempts without a material credential/app correction. Obtain which private screen the user is viewing and guide one specific step rather than repeating unclear instructions. No scoring, feed, schedule, deployment or client action changed.

## Different owner-named account and app discovered — 21 November 2026

Owner identifies jnkonlinecoaching@gmail.com as the account to use, distinct from the previously verified Admin jnkcoachingsystems@gmail.com. Normal sign-out and owner-private sign-in completed. Public Marketplace's visible profile menu contains jnkonlinecoaching@gmail.com and not the previous email. Normal Created Apps inventory at /user/build lists JNK ATTENDANCE TRACKER, Server-to-Server OAuth, Account Level, Activated/Live on your account, updated Nov20 09:37PM as displayed; management reference904qTeSrTjuqy39dX2AWYg. The same inventory lists GHL as an activated Webhook-only app; it was not opened or modified. The earlier c5TjUvqPSjG-L6IAasY-lQ reporting app was not present in this observed inventory. This establishes a different login/app target, not whether two logins share a business account or whether stored credentials belong to either app.

Navigated directly to the new tracker's safe /scope, never its default /credentials or Feature. After loading, one visible saved scope table contains951distinct checkbox/optional-flag grant rows: both approved scopes present and required/optional:false,949other distinct rows. Hidden tables/dialogs were excluded in the final count; visible dialog count0. No unexpected names, keys, tokens or participant data output. A loading-only result of zero rows was not treated as actual permission absence. The tracker is substantially broader than the approved exact two-scope setup. Counts differ from earlier OAuth475tokens, so no causal equivalence or credential binding is proven.

Do not change this different active app under an assumption it has no other consumer. Ask owner to confirm JNK ATTENDANCE TRACKER is dedicated only to this dashboard and explicitly approve restricting its saved grants to the two approved required reads. Otherwise leave it alone and choose a dedicated app in the intended account. No scopes, activation, roles, credentials, webhooks, scoring, jobs, deployment or CSM access changed in this discovery; no new auth/report request. Do not ask for keys again during this investigation.

## Owner-approved exact scope restriction persisted — 28 November2026

Owner confirms new tracker is dedicated solely to dashboard and approves restriction. Fresh normal menu shows jnkonlinecoaching@gmail.com; exact target/app heading is JNK ATTENDANCE TRACKER904qTeSrTjuqy39dX2AWYg. Initial visible table951grants. Normal picker bulk category clear reached0selected without any draft save, then selected only the two approved read scopes and used visible Done. Fresh exact /scope reload verifies2distinct saved grants, both required/optional:false, no visible pending-update/Submit Updates control. This is a verified UI scope correction, not token association or report access proof. Keys, activation, roles, other apps, event subscriptions, scoring and jobs unchanged; Credentials/Feature not opened. Config remains6, Zoom declarations1/all, runtime_sync noop. No new OAuth/instance/report request; owner then asks for full private GitHub export and portability audit. Pause runtime verification for that request and do not ask again for keys. Existing bounded exact-scope gate/caps remain unchanged.
