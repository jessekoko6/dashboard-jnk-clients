# GHL reminder-branch integration reference

User clarified on 29 October 2026 that a miss should be recorded ONLY when the actual No/check-in-missing branch reaches the existing reminder SMS, reported Thursday05:00. The weekly reminder workflow supplied is a57932aa-0ad1-4992-aa17-42e3c83fc6df. Its visible DOM identifies No branch db4a15d0-8f80-45e4-9d23-a0fd19de4413, reminder SMS850468f6-17da-4b7b-af3e-cd69f404f9d5, next wait63f73c53-a5cf-4b3c-b829-8ea7ce3550eb; YES brancheb069b44-055e-4e32-8f79-d856aafdb573. Workflow is currently published/Saved; no changes have been saved in this integration pass. Do not modify sends, wait times, enrollment or GHL tag cleanup. Do not run Test Workflow on a real client because that may send an SMS.

Official standard outbound webhook guide: https://help.gohighlevel.com/support/solutions/articles/155000003299-workflow-action-webhook-outbound- (updated16March2026). Standard Webhook supports POST URL and CUSTOM DATA key/value pairs. It sends all standard/custom contact fields by default, plus location, applicable workflow{id,name}, and trigger-dependent data; this is not a minimal payload. Official guide does not show Authorization headers in its standard Webhook configuration. Inspect actual UI before choosing. Do not send client data to public webhook testing sites.

Custom Webhook guide: https://help.gohighlevel.com/support/solutions/articles/155000003305-workflow-action-custom-webhook (updated11Dec2025). Supports Bearer/header authentication, custom JSON/raw body under CUSTOM event mode, controlled fields, POST and action testing/response capture. Prefer auth headers, not URL secrets.

Premium status: https://help.gohighlevel.com/support/solutions/articles/48001238167-guide-to-custom-webhook-workflow-action (updated19Dec2024) explicitly labels Custom Webhook an LC Premium Action, requires premium enabled and describes100freeexecutions. Action failure may skip or retry with exponentialbackoff. Do not silently enable a paid premium action or change billing. Actual current price/availability must be confirmed in account UI or official current pricing before activation. Standard outbound action may avoid premium but can carry excess fields/no custom auth; verify UI.

Shared-login preference: user no longer wants separate coach emails now; they intend to share the existing approved Head Coach login. Explain that this gives everyone all-client Head Coach access and a shared actor name/audit trail. Do not weaken auth, create dummy accounts, publish private records or claim individual-coach privacy on a shared login.

## Paid Zapier alternative confirmed by user

User clarified29October2026 20:13 that Zapier is PAID, notfree. No GHLpremium action was approved. Existing Zapier connector exposes LeadConnector with fiveconnections, but a plainWebhooksrelay doesnotrequirechoosingaLeadConnectorOAuthconnection. OfficialZapier support confirms WebhooksbyZapierCatchHook plus outboundPOST/headers onProfessional/Team/Enterprise: https://help.zapier.com/hc/en-us/articles/8496083355661-How-to-get-started-with-Webhooks-by-Zapier. CatchHookURLs aresecrets; keepprivate. Zapierreturns200forcatchhooks evenifZapdisabled, soGHLsuccess alone isnotproof ofdashboarddelivery.

Officialplan/taskmechanics https://zapier.com/pricing: triggers/polling do notcounttasks; a successfulforwardactionconsumesexistingallowance. Noadditionalsubscriptionguarantee/taskquota asserted. DiscoveryconfirmedWebhooks app WebHookCLIAPI@1.2.0 triggerhook_v2 noauthparamsoptionalkey; LeadConnectornativeapphasonlypipeline_stage_changedtrigger, notSMSsentevent. ThuschosenrouteisGHLexistingbranch→standardoutboundWebhook→ZapierCatchHook→authenticateddashboardPOST, subjecttoactualGHLstandardWebhookUIandvalidatedpayload. AvoidGHLpaidCustomWebhookifstandardactioncanexpresssufficientsourceeventdata. SecuretokenmustbeconfiguredviaZapiereditor/advertisedprotectedreference,neverembeddedindurableworkflowTypeScriptsource. Directbranchadapteranddisablecalendar-inferredmissesarenotimplementedinthispassyet; noautomationnewlyactivated. Existingdashboardcorejobsunchanged.

## Verified relay activation — 30 October 2026

- A private Zapier workflow, `ghl-missed-checkin-to-jnk-client-care`, is enabled with a successfully claimed Catch Hook trigger.
- The GHL sender webhook URL is configured privately in GHL/Zapier and intentionally excluded from this repository.
- The relay accepts only the JNK location, explicit `checkin_missed` metadata, a weekly or biweekly cadence, an approved survey mapping, and an explicit contact ID. Other payloads are skipped.
- Dashboard authorization is stored in the `JNK CLIENT DASHBOARD #2` API by Zapier connection, never in source code or this file.
- A validation-only test with a synthetic contact ID passed: the dashboard authentication endpoint returned HTTP 204 and no client case, source event, or client message was created.
- The dashboard receiver at version `a0d8f33ebda070e70ce1d8bcb0836da4eac392ef` enriches accepted events from the current imported GHL roster; it does not trust webhook-supplied coach or eligibility data.
- Remaining setup: add a standard GHL Webhook action immediately after each existing weekly/biweekly **Check in Reminder SMS**. It must not replace or change the SMS, waits, tags, loops, enrollment, or client eligibility.
