# Kinwell

Kinwell is a family medication tracker with a caregiver console and a large-type patient interface. The initial Bennett household contains fictional profiles, dose history and readings. The **Care circle** page accepts new patients. Sample profiles do not trigger external caregiver alerts.

## Run on your computer

Install Node.js 22.13 or later. Extract the entire ZIP. On Windows, double-click **Start Kinwell.cmd**. On any supported operating system, run this command from the extracted folder.

```sh
node server/local.mjs
```

Open **http://127.0.0.1:4317**. The standalone server uses Node’s built-in SQLite module and the libraries included under `public/vendor`. It needs no npm installation. Leave the server running for scheduled reminders. The local listener accepts only loopback traffic. Register with an email, name, password (12 characters minimum), and account type. A caregiver account has its own household. In Care circle, choose Invite patient and share the single-use link. A patient registers or signs in, then confirms Connect account. The connection persists across logins. JWT signing keys are generated and stored on the server. New registrations do not automatically inherit records from the older shared caregiver login. Use the hosted implementation for different devices.

Local records, pairing sessions and photos are stored under `.kinwell/`. You can change the data folder with `KINWELL_DATA` and the listening port with `PORT`. Back up the data folder with the server stopped. Never expose the loopback development server through a public tunnel.

## Using the application

1. In **Care circle**, add a patient. Use **Add medication** to enter the prescribed strength, quantity per dose, inventory, schedule and grace window. Review the exact dose times before saving. For a visual reference, attach a photo of the patient's own medication.
2. Open **Patient** for the simplified schedule. A caregiver can preview each patient's view. A one-time pairing link gives a separate patient session access to that patient's records. The receiving device must be able to reach the host and meet its audience/access requirements. Pairing links expire after 15 minutes and paired device sessions after 30 days.
3. Use a dose card to record taking a dose, snooze, or skip with a reason. Logged consumption updates stock. The caregiver console receives revision updates through Server-Sent Events.
4. In **Settings**, configure the household time zone, notification channel and caregiver contact. Delivery requires both account opt-in and a configured provider. Device voice and push permissions are controlled by the patient.
5. Use **Doctor reports** to select a patient and month, preview recorded adherence and vitals, and export a PDF. Reports reflect entries that exist in the selected reporting period.

## Prescription scanning and labels

The English on-device scanner runs Tesseract.js in a browser worker. The engine and language model load from the application itself. Printed text generally reads more reliably than handwriting. Compare every scanned draft with the original prescription before activating a schedule. If a field is unreadable, enter it manually. Optional cloud OCR sends a selected image to OCR.space only after confirmation.

The medicine checker retrieves published drug labels from openFDA. It displays drug-interaction and adverse-reaction text with source links. Matching a second medicine's name in label text is a screening aid with incomplete coverage. A blank search result cannot establish that medicines are safe to combine. A pharmacist or prescriber can review the regimen.

Proof photos are check-in attachments. The platform records the patient's action and does not authenticate pill identity or ingestion.

## Optional server settings

Set secrets in the server environment. For a local environment file, copy the field names in `.env.example` and run `node --env-file=.env server/local.mjs`. For a hosted Site, use runtime environment variables.

| Setting | Use |
| --- | --- |
| OCR_SPACE_API_KEY | Optional cloud prescription OCR |
| OPENFDA_API_KEY | Optional higher openFDA request quota |
| TWILIO_ACCOUNT_SID | SMS, WhatsApp and automated voice provider account |
| TWILIO_AUTH_TOKEN | Twilio authentication. API key and API secret are also supported. |
| TWILIO_FROM | Provisioned SMS sender |
| TWILIO_VOICE_FROM | Optional separate voice-enabled sender |
| TWILIO_WHATSAPP_FROM | Provisioned WhatsApp sender |
| TWILIO_WHATSAPP_CONTENT_SID | Approved WhatsApp outbound notification template |
| VAPID_SUBJECT | Optional push-service contact URI for the operator |

Use a verified recipient and approved sender for the channel. An accepted provider request confirms submission. Actual delivery depends on the provider, recipient's device and connectivity.

## Server deployment

The hosted application uses a Vinext/Cloudflare Worker, D1 database binding `DB`, and R2 photo bucket binding `BUCKET`. Sites provides signed-in identity headers. Each caregiver's household is derived from their verified identity. Patient write permissions are checked server-side. Self-hosting requires an authenticated reverse proxy or an equivalent identity adapter that strips external identity headers and injects a verified user ID.

Install locked dependencies with `npm ci` and build with `npm run build`. For Sites, package the resulting worker and versioned migrations using the Sites publishing workflow. Scheduled operation needs a host that invokes the worker's minute cron. The standalone server runs an equivalent 30-second loop. Persistent storage is required for both configurations.

## Source layout

- `public/` contains the browser interface, local OCR, service worker, PDF exporter, pillbox illustration, and third-party runtime files.
- `server/` contains the scheduling and adherence engine, role enforcement, provider integrations, and standalone runtime.
- `db/` and `drizzle/` contain the SQL schema and deployment migration.
- `worker/` and `app/` contain the hosted entry points.

The pill organizer artwork is an original generated illustration. Its brief was a translucent pale mint four-compartment organizer with an open lid and two loose tablets, rendered in three-quarter perspective for the green daily progress banner. Library licenses are included with the bundled vendor files.