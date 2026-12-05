# Wacom - Treasury Signature Capture Server

Centralized signing server for Business Central treasury transactions. Railway-hosted, station-routed Wacom capture.

## Features
- **Station-scoped** kiosk (`/s/<STATION>`) + monitor (`/m/<STATION>`) with login
- Dispatch polling from Business Central `signpadDispatches` API
- Live signature streaming via SSE (`/api/session/events`)
- BC OAuth2 client_credentials + token caching

## Quick Start (local)

```bash
cp config.example.json config.json   # fill CLIENT_ID / CLIENT_SECRET
npm start
# open http://localhost:3000/login
```

Or with env vars (Railway):

```
TENANT_ID, ENVIRONMENT, COMPANY, COMPANY_GUID, CLIENT_ID, CLIENT_SECRET
AUTH_SECRET=optional_dedicated_session_secret
PORT=3000
```

## Routes
- `GET /login` - login page
- `GET /s/:station` - Wacom signpad (requires station match)
- `GET /m/:station` - monitoring view with live strokes
- `POST /api/login` / `POST /api/logout`
- `POST /api/session` / `GET /api/session/current` / `POST /api/session/skip`

## Deploy to Railway
Connect repo, set env vars above. `config.json` is gitignored - never commit secrets.

## Station access

Start at `/` and enter both the BC user ID (or Wacom user name) and its assigned station code. The active assignment in BC is checked before a session is issued. Station codes are routing identifiers, not passwords. This preserves the existing BC-setup sign-in model; Microsoft Entra authentication or another identity provider is needed if proof of account ownership is required.

Station pages and business-data APIs require a signed HttpOnly cookie for the selected station. Unsigned `/s/:station` and `/m/:station` visits return to `/`; changing the URL cannot grant access to another station. Static HTML cannot bypass this check. Tokens are not accepted in URL parameters or local storage. POST requests must originate from the same portal. Each station login lasts 12 hours; active setup checks are cached for up to 15 seconds. Sign out clears only the selected station's cookie.

### Parallel stations in one browser

Eight or more stations can be signed in independently, including separate tabs of the same browser profile. Each successful login sets its own `ws_station_<CODE>` HttpOnly cookie rather than replacing a shared login cookie. Signing in or out at one station does not change the other stations' cookies, documents, or drawings. Start a new tab at `/` and sign in with that station's registered user/code pair.

The station in the page URL or API query/header selects which signed cookie to validate; it does not authorize access by itself. The signed token must match that station and its active BC setup. Requests without a station selector are accepted only if the browser has exactly one station identity. Legacy `ws_token` logins remain supported for their own station during rollout. Signing out also expires a legacy cookie for that same station, while preserving legacy logins for other stations.

The signing key uses `AUTH_SECRET`, with the existing BC client secret as a fallback. There is no built-in default secret. Use the same key across instances. Legacy `APP_USERS` and `STATION_PINS` values are not used by the BC-setup login. `/api/debug` is disabled.

## Saving documents

Completion is confirmed only after both the signature and the PDF have been accepted by BC. PDF errors keep the signature visible for retry; retries reuse the same generated PDF bytes while the process remains available. The AL upload procedure handles the completed dispatch state. The browser monitor displays signing activity and does not replace the signing station.

## Checks

Run `npm test` (Node 18 or later) for authentication, station isolation, token refresh, and PDF retry checks. Tests use mock BC responses and never write to a tenant.

## Hosting limits

Document sessions and live strokes remain in process memory, as in the original implementation. For reliable operation across multiple serverless instances or cold starts, use shared session storage/pub-sub or a persistent server. The BC dispatch is authoritative, but a live canvas or retry PDF is not durable across process loss. The existing PDF renderer is still a single-page layout; long vouchers require pagination.

## Skipping stuck requests

Publish DigitalSignature 1.0.0.2 before using **Skip document**. The confirmation closes the pending request through TreasureSignature_SkipDispatchByKey on the existing TreasureSignature service. BC records Skipped status and operator/time, keeps the audit row and received signature/PDF, and frees the station. A skip does not finish a missing PDF or replace a previously received signature. Completed requests remain Signed. Reopening a Signed/Skipped request with a new signature revision is supported after publishing DigitalSignature 1.0.0.3.

Save and skip require the current dispatch-bound session ID. The server verifies a request is still pending in BC before uploading a signature. A failed BC skip keeps the current document available. No local-only dismissal or DELETE fallback is used.

## Recapturing a signature

Publish DigitalSignature 1.0.0.3. In Business Central, Take Vendor Signature asks for confirmation before retaking an existing signature. A fresh Request_ID identifies each attempt; the portal resets its canvas and transaction cache for a new attempt, even for the same document. Signature, PDF, and skip writes carry the request ID to the version-aware BC actions. Failed version-aware writes never fall back to unversioned PDF uploads. Old sessions cannot save or skip a replacement request.

The prior finalized Contact/Treasury signature remains in place during capture. A successful replacement PNG and PDF atomically replace the current image and attach the new signed PDF. Previous PDFs and capture history remain in BC for audit. Skipping a recapture keeps the prior finalized image.

## Vendor application report

Publish DigitalSignature 1.0.0.5 and send a fresh request to activate the revised report. The Treasury API advertises vendorReportVersion = 1; GetVendorReportData on the existing TreasureSignature service supplies the actual contact name and selected vendor application entries. Older extensions keep the existing report until this capability is present.

The screen and PDF omit transaction/account details, contact numbers, currency factor, and the old FX line columns. Each selected entry appears in four columns: External Document No. followed by literal BC Amount to Apply, literal Remaining Amount, and Amount to Apply minus Remaining Amount. Preserve signs and decimal strings; do not substitute Expected/Actual USD values or reinterpret the columns as invoice/payment balances. Totals are exact decimal arithmetic and grouped by currency. Long PDFs paginate and keep the final summary beside the signature where possible.

Report failures block capture, show an error, and keep Skip available. BC fingerprints the displayed application data and contact; submission is rejected if these change after dispatch. Existing signed PDFs are not regenerated by the upgrade. The new format applies to fresh requests on the upgraded extension.

Version 1.0.0.5 selects Vendor Ledger Entries by Applies-to ID equal to the Treasury Document No. (for example G02036), limited to its vendors. It does not require a journal application ID. No matching ledger entries raises an actionable selection error. Remaining Amount to Apply is the report caption for the literal BC Remaining Amount field. Send a fresh request after upgrading; prior PDFs remain unchanged.
