# JNK Client Care

Retention desk for JNK coaching. Coaches sign in with Google, see who is slipping, and work the follow-ups. The roster comes from GoHighLevel. Workout activity and messages come from Trainerize. Missed weekly check-ins arrive from the existing Zapier branch.

## Run it locally

You need Node 22 and an empty MySQL database.

```bash
npm install
cp .env.example .env
# create the database, then put its URL in DATABASE_URL
npm run dev
```

The app listens on port 4317 unless `PORT` is set. On startup it applies `drizzle/` migrations and seeds `jessekoko6@gmail.com` as head coach.

Outside production, set `AUTH_DEV_LOGIN=true` to sign in without Google. That switch is ignored when `NODE_ENV=production`.

```bash
npm test
npm run build
npm start
```

`GET /api/health` returns `{ "ok": true }` when the database is up.

Deployment steps, every environment variable, and the cutover from the current host are in [DEPLOY.md](DEPLOY.md).
