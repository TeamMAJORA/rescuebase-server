# RescueBase Server (Backend)

The API for RescueBase: Integrated Shelter Management and Adoption Information System, by Team MAJORA.

Built with Node.js, Express 5 and MongoDB (Mongoose). It handles accounts, animals, adoptions, foster care, rescues, Lost & Found, GIS, donations, notifications, reports and emails.

## Rules (read first)

- Never commit `.env` or `config/serviceAccountKey.json`. Both are in `.gitignore`; keep them there.
- Ask the team lead for the real `.env` values. Do not post them in chats or screenshots.
- Use test accounts and a test database when testing. Back up the database before running a script in `scripts/`.
- Start this server before the frontend.

## Requirements

| Tool | Version | Check |
|---|---|---|
| Node.js (LTS) | 20 or newer (22 recommended) | `node -v` |
| npm | comes with Node.js | `npm -v` |
| Git | any | `git -v` |
| MongoDB | Atlas cluster or local MongoDB | MongoDB Compass (optional) to view data |
| Gmail account with an App Password | for sign-in codes and emails | |
| Cloudinary account | for photo uploads | |
| Firebase project (service account) | for Google sign-in | |
| AI service (`ai-model`) | optional | match scores and intake forecast; the rest works without it |

## Setup

1. Install the packages:

   ```bash
   cd rescuebase-server
   npm install
   ```

   This installs everything in `package.json`, including express, mongoose, bcrypt, jsonwebtoken, firebase-admin, nodemailer, cloudinary, multer, helmet, express-rate-limit, cors, node-cron, qrcode and archiver.

2. Create a file named `.env` in `rescuebase-server/` with these keys:

   ```env
   # Server
   PORT=5000
   CLIENT_URL=http://localhost:5173
   MONGO_URI=

   # Login tokens
   JWT_SECRET=

   # Email (Gmail + App Password)
   EMAIL_USER=
   EMAIL_PASS=

   # Photo uploads
   CLOUDINARY_CLOUD_NAME=
   CLOUDINARY_API_KEY=
   CLOUDINARY_API_SECRET=

   # Firebase Admin (from the service account JSON)
   PROJECT_ID=
   PRIVATE_KEY_ID=
   PRIVATE_KEY=
   CLIENT_EMAIL=
   CLIENT_ID=
   AUTH_URI=
   TOKEN_URI=
   AUTH_PROVIDER_CERT_URL=
   CLIENT_CERT_URL=
   UNI_DOMAIN=googleapis.com

   # AI service (optional)
   ML_SERVICE_URL=http://127.0.0.1:8000/rescuebase/ai
   BEHAVIORAL_AI_URL=http://127.0.0.1:8000/rescuebase/ai
   ML_SERVICE_TOKEN=

   # Scheduled reminders (Vercel cron)
   CRON_SECRET=
   ```

   `CLIENT_URL` can list more than one site, separated by commas. The first one is used in QR tag links.

3. Start the server:

   ```bash
   node .
   ```

   It runs on http://localhost:5000. Open http://localhost:5000/health to check that it is online.

## Scripts

| Command | What it does |
|---|---|
| `node .` | Starts the API (port 5000). `npm start` does the same |
| `npm test` | Runs the unit tests in `tests/` (no real database or email needed) |
| `node scripts/seedShelters.js` | Adds Cebu and Lapu-Lapu shelters, pounds and vet clinics to the GIS map |
| `node scripts/migrateUserCredentials.js` | One-time: moves login data from users into usercredentials. Run before starting the updated server. Safe to run again |
| `node scripts/migrateLostFoundClaims.js` | One-time: moves old single claims into the claims list. Safe to run again |
| `node scripts/linkGisAndLostFound.js` | One-time cleanup: fixes Lost & Found map points and removes duplicate or demo map pins |

There is no auto-restart. Stop the server (`Ctrl + C`) and run `node .` again after changing code or `.env`.

## Other tests

- Integration (Postman/Newman): see `tests/integration-testing/README.md`.
- Alpha (Playwright): see `tests/alpha-testing/README.md`. It is a separate project with its own `npm install`.

## Folder guide

| Folder | What is inside |
|---|---|
| `routes/` | API endpoints (`/api/...`) |
| `controllers/` | What each endpoint does |
| `models/` | MongoDB schemas |
| `middleware/` | Login checks, roles, error handling |
| `services/` | Email, AI calls, forecasts, matching |
| `jobs/` | Vaccination and foster update reminders |
| `utils/` | Shared helpers |
| `scripts/` | One-time database scripts |
| `api/` | Vercel entry point |

## Deployment

- `vercel.json` routes all requests to `api/` and runs the reminder jobs daily through `/api/cron/...` (needs `CRON_SECRET`).
- The current setup runs the server on the team PC behind ngrok at `/rescuebase/be`. The frontend reaches it through the Vercel rewrite.

## Troubleshooting

| Problem | Fix |
|---|---|
| `MongoServerSelectionError` | Your IP is not allowed in Atlas: Network Access > add your IP. Or `MONGO_URI` is wrong |
| `Port 5000 already in use` | Close the other server window, or change `PORT` |
| Sign-in codes not sent | Check `EMAIL_USER` and `EMAIL_PASS` (must be a Gmail App Password) |
| Photo upload fails | Check the three `CLOUDINARY_` keys |
| Google sign-in fails | Check the Firebase Admin keys; `PRIVATE_KEY` must keep its `\n` line breaks |
| Match scores or forecast unavailable | The AI service is off, or `ML_SERVICE_URL` / `BEHAVIORAL_AI_URL` is wrong |
| Frontend blocked by CORS | Add the frontend address to `CLIENT_URL` |
