# Port notes

The Manus export zip was named in the task but was not on disk in this environment (`/agent/uploads/...` never appeared). The live site was also down for billing, so this build could not be a line-by-line copy of the old UI or its tests.

What was kept from the running system:

- Stack: Vite, React, Express, tRPC, Drizzle, MySQL.
- Webhook paths that are already live: `POST /api/integrations/ghl/branch-missed`, `POST /api/integrations/ghl/verify`, `POST /api/integrations/trainerize/messages`.
- The missed-check-in event shape and Wednesday 5:00 / Thursday 00:00 America/Chicago window from the Zapier workflow `ghl-missed-checkin-to-jnk-client-care`.
- Trainerize group id and `TR-SecretKey` header from the webhook registration email.
- GoHighLevel client fields `contact.client__coach_assigned`, `contact.client_start_date`, and `contact.program_end_date`.
- The five job cadences, email gating through `retention_memberships` / `JNK_HEAD_COACH_EMAILS`, and graceful behavior when `OPENAI_API_KEY` is empty.

What could not be copied:

- The old screen layout, copy, and CSS.
- Any tests that shipped inside the zip.
- The exact GoHighLevel form id used to detect a completed check-in. The 15-minute job polls form submissions in the open window and also accepts the branch webhook. Coaches can mark a check-in received by hand.
- Storage, image, voice, maps, and other template features. They are not in this app.
