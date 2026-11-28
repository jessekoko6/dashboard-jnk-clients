# Deploy JNK Client Care on Railway

This is the desk coaches use to see who is slipping: missed weekly check-ins, quiet workouts, and follow-up notes. It starts empty. Nothing is copied over from the old database.

You do these steps once, in order. A "variable" is a setting you paste into Railway. You never put these values in the code or in a chat.

## 1. Create the Railway project

1. Go to [railway.com](https://railway.com) and sign in.
2. Click **New Project**, then **Empty project**.
3. In that project, click **New**, then **Database**, then **Add MySQL**. Wait until it says it is ready.
4. Click **New** again, then **GitHub Repo** (or upload this folder) and pick this app. Railway should notice the `Dockerfile` and `railway.json`.
5. Open the app service, then **Settings**, then **Networking**, and click **Generate Domain**. Copy that address. It looks like `https://something.up.railway.app`. You will use it everywhere below as the new site address.

The app runs its database setup by itself the first time it starts. You do not run a separate migration command. If you ever want to run it by hand on a machine that has the code and `DATABASE_URL`, use `npm start` (migrations run before the server listens) or, for a one-off, `npx tsx -e "import { runMigrations } from './server/db.ts'; await runMigrations()"`.

Health check path, already set in `railway.json`: `/api/health`. When it is happy, opening `https://YOUR-DOMAIN/api/health` shows `"ok": true`.

## 2. Variables

Open the app service, then **Variables**. Add each row. Railway's MySQL plugin can fill the database ones for you: click **Add variable reference** and pick the MySQL service. Either paste one `DATABASE_URL`, or reference `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, and `MYSQLDATABASE`. The app accepts both styles. `MYSQL_URL` also works.

| Variable | What it is | Where Jesse gets it |
| --- | --- | --- |
| `DATABASE_URL` | The MySQL address, user, password, and database name in one line. | Railway MySQL plugin → **Connect** → the URL that starts with `mysql://`. Skip this if you referenced the `MYSQL*` variables instead. |
| `SESSION_SECRET` | A long random password that signs the login cookie. Not a Google password. | Make one up. On a Mac: Terminal, run `openssl rand -base64 32`, paste the result. Do not reuse it anywhere else. |
| `APP_URL` | The public site address, no slash at the end. | The domain you generated in step 1, including `https://`. |
| `GOOGLE_CLIENT_ID` | The public half of Google sign-in. | Google setup in the next section. |
| `GOOGLE_CLIENT_SECRET` | The private half of Google sign-in. | Same Google screen. Treat it like a password. |
| `JNK_HEAD_COACH_EMAILS` | Comma-separated emails that are always head coaches. | Start with `jessekoko6@gmail.com`. Add Emma's Google email if she should see every client and manage the team. The app also seeds `jessekoko6@gmail.com` even if this is blank. |
| `CRON_SECRET` | Shared password for the five scheduled job URLs. | Another `openssl rand -base64 32`. Only Railway (or you, when testing) should know it. |
| `JNK_WEBHOOK_SECRET` | Shared password for the GoHighLevel missed-check-in zap. | Another random string. You will paste the same value into Zapier. |
| `GHL_API_TOKEN` | Private integration token for the JNK GoHighLevel location. | GoHighLevel setup below. |
| `GHL_LOCATION_ID` | Which GoHighLevel account to read. | The missed-check-in zap already uses `sTATGdVMRKSG0iclq2nb`. That is the JNK location. You can confirm it in HighLevel under **Settings → Business Profile**. |
| `TRAINERIZE_API_TOKEN` | API token Trainerize issued for the studio. | The token ABC Trainerize support sent when API access was approved. It is not the webhook key. |
| `TRAINERIZE_GROUP_ID` | The studio's group number. | `287131`. That is the group on the webhook they registered. |
| `TRAINERIZE_WEBHOOK_SECRET` | The `TR-SecretKey` Trainerize sends with each message. | The dedicated key you gave Trainerize for the incoming-message webhook. If you leave this blank, the app accepts `JNK_WEBHOOK_SECRET` in that header instead. Prefer a separate value. |
| `OPENAI_API_KEY` | Turns on written check-in insights and message drafts. | [platform.openai.com/api-keys](https://platform.openai.com/api-keys). Optional. With it empty, the desk still works and shows a plain summary the coach can edit. |
| `OPENAI_BASE_URL` | Only if you are not using OpenAI's own site. | Leave as `https://api.openai.com/v1`, or set another OpenAI-compatible address. |
| `OPENAI_MODEL` | Which model writes the notes. | `gpt-4o-mini` is a fine default. |
| `JNK_CSM_EXPORT_ENABLED` | Turns the read-only client export on or off. | `false` until you want it. Then `true`. |
| `JNK_CSM_EXPORT_READ_KEY` | Password for that export. | Another random string. Send it only to whoever downloads the export. |
| `GHL_CLIENT_TAG` | Optional. If set, only contacts with this exact tag are clients. | Leave blank to use the current rule: a contact is a client when they have a start date or a tag containing "client". |
| `SCHEDULER_ENABLED` | Runs the five jobs inside the web service. | Leave as `true`. Set `false` only if you add a separate Railway cron service that calls the URLs below. |
| `ACCOUNT_TIME_ZONE` | Clock used for the Wednesday check-in window. | `America/Chicago`. That matches the zap that is live today. Do not change it unless you also change the zap. |
| `PORT` | Leave this alone on Railway. | Railway sets it. Locally it defaults to `3000`. |
| `AUTH_DEV_LOGIN` | Local testing only. | Never set this on Railway. Production ignores it. |

After the variables are saved, Railway redeploys. Wait until the deployment is green, then open `/api/health`.

The five jobs, and how often they run when `SCHEDULER_ENABLED` is true:

| Job | How often | URL, if something else calls it |
| --- | --- | --- |
| GoHighLevel roster | Every 2 hours | `POST /api/scheduled/ghl-roster` |
| Check-ins | Every 15 minutes | `POST /api/scheduled/checkins` |
| Retention reassessment | Every 30 minutes | `POST /api/scheduled/retention` |
| Trainerize workouts | Every hour | `POST /api/scheduled/trainerize` |
| Trainerize messages | Every 5 minutes | `POST /api/scheduled/trainerize-messages` |

They take a MySQL lock, so a second copy (a second server, or a cron hit while the in-process job is already going) skips instead of doing the work twice. A caller must send header `x-cron-secret` set to `CRON_SECRET`.

## 3. Google sign-in

1. Open [console.cloud.google.com](https://console.cloud.google.com) with the Google account that should own this app (jessekoko6@gmail.com is fine).
2. Create a project named `JNK Client Care` if you don't already have one.
3. Go to **APIs & Services → OAuth consent screen**. Choose **External**. App name: `JNK Client Care`. Support email: your email. Add yourself as a test user if the app stays in testing. You only need the scopes Google adds for email and profile. You do not need a privacy-policy URL for a private coaching tool, but Google may ask for one later if you publish the consent screen.
4. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**. Application type: **Web application**. Name: `JNK Client Care`.
5. Under **Authorized redirect URIs**, add exactly:
   `https://YOUR-DOMAIN/api/oauth/callback`
   For a laptop test also add `http://127.0.0.1:3000/api/oauth/callback` (or whatever PORT you use). The sign-in button goes to `/api/auth/google`; Google sends the person back to `/api/oauth/callback`.
6. Copy the client ID into `GOOGLE_CLIENT_ID` and the client secret into `GOOGLE_CLIENT_SECRET`.
7. Set `APP_URL` to the same `https://YOUR-DOMAIN` with no path on the end.
8. Redeploy, open the site, and click **Continue with Google** using `jessekoko6@gmail.com`. You should land on an empty roster. A different Google account should see "Not on the roster."
9. As Jesse, open **Team** and add each coach's Google email. They can then sign in. Turning a row off locks that email out without deleting history.

## 4. GoHighLevel private integration token

1. In HighLevel, switch into the JNK location.
2. Go to **Settings → Private Integrations** (sometimes labeled **Integrations → Private Integrations**).
3. Create one named `JNK Client Care`.
4. Turn on read access for contacts, custom fields, and forms. This app does not send messages or change contacts.
5. Copy the token once. HighLevel will not show it again. Paste it into `GHL_API_TOKEN`.
6. Set `GHL_LOCATION_ID` to `sTATGdVMRKSG0iclq2nb`.

The next roster job pulls contacts that look like coaching clients (a start date, or a tag with the word client). Check-in form submissions during the Wednesday window count as a completed check-in.

## 5. Trainerize

You already have an API token and group `287131`. Put the token in `TRAINERIZE_API_TOKEN` and the group in `TRAINERIZE_GROUP_ID`.

The message webhook uses a different secret, sent in the header `TR-SecretKey`. Put that in `TRAINERIZE_WEBHOOK_SECRET`.

Workouts are read from Trainerize. Messages that hit the webhook are stored. The 5-minute job also pulls recent threads for clients who have been quiet, so a missed webhook can still show up.

## 6. Cutover

Do this only after `/api/health` is ok and you have signed in.

### Missed check-ins (Zapier)

The workflow is named `ghl-missed-checkin-to-jnk-client-care`.

1. Open it in Zapier.
2. Find the dashboard address `https://jnkcare-kthpgain.manus.space`. Replace it with `https://YOUR-DOMAIN`. There are two paths and both must move:
   - `POST /api/integrations/ghl/events` for roster and check-in events
   - `POST /api/integrations/ghl/branch-missed` for a missed check-in from the zap
   - `POST /api/integrations/ghl/verify` for the test call
3. On that same request, add a header:
   - Name: `x-jnk-webhook-secret`
   - Value: the same string you put in `JNK_WEBHOOK_SECRET`
   The current workflow does not show that header in its file. The new site rejects the call without it.
4. Publish the workflow.
5. Use the workflow's validate/test path, or wait for a real missed check-in after Thursday midnight Central. A good delivery shows up as a client and an open follow-up.

Leave the GoHighLevel reminder timing alone. This zap only forwards the "they missed it" outcome.

### Trainerize messages

Ask Trainerize to change the `msg.received` webhook URL from:

`https://jnkcare-kthpgain.manus.space/api/integrations/trainerize/messages`

to:

`https://YOUR-DOMAIN/api/integrations/trainerize/messages`

Keep the header name `TR-SecretKey` and the same key. Ask them to keep every other webhook they already have. Then have one client send a direct message and confirm it shows on that client's page.

### After both tests pass

Stop using the old site. This database starts empty on purpose, so the roster fills on the first GoHighLevel sync and from new check-in events. Old history on the previous host is not imported.

## 7. What the desk does

- **Roster.** Clients, risk, coach name, last check-in, last workout.
- **Follow-ups.** A task opens when someone is at risk. Coaches mark it done or snooze it.
- **Risk cases.** Missed check-in, no workouts in the first 30 days, or a quiet later week.
- **Client page.** Check-in weeks, stored Trainerize messages, a coach note, and a draft you copy into Trainerize yourself. The app does not send the message.
- **Team.** Head coaches add or turn off emails.

Weekly window, matching the zap: opens Wednesday 5:00 AM Central, due Thursday 12:00 AM Central. A miss is only accepted after that deadline.
