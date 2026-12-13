# Fortnox read-only gateway

A small local service that gives bots **read-only** access to the Fortnox
accounting API. It holds the OAuth credentials and tokens in one place, enforces
an endpoint allowlist, issues one API key per bot, rate limits every tenant and
writes an audit log of every read.

Node 20 or newer. No npm dependencies.

```
Bot 1 ─┐
Bot 2 ─┼─► 127.0.0.1:4711 ─► api.fortnox.se
Bot 3 ─┘        │
                ├─ macOS Keychain: client id, secret, refresh tokens
                └─ logs/read-audit.jsonl
```

## Why a gateway

- Secrets and tokens live in exactly one process, not in every bot.
- Bots never see Fortnox credentials, only their own gateway key.
- The allowlist makes write calls impossible: there is no code path for them.
- One bot can be disabled without touching the others.
- Every read is logged: who read what, when, and how many rows came back.

## Quick start

```sh
git clone <repo> fortnox-gateway
cd fortnox-gateway
npm test            # no network, no keys needed
npm start           # http://127.0.0.1:4711
```

Create a bot key (the key is printed once, only its hash is stored):

```sh
npm run new-bot-key -- invoice-bot wd-clinic,west-estetik
```

Check it:

```sh
curl http://127.0.0.1:4711/health
curl -H "X-Bot-Key: fng_..." \
  "http://127.0.0.1:4711/fortnox/wd-clinic/supplierinvoices?filter=unpaid"
```

## Configuration

`config/default.json` holds companies, ports and bot hashes. No secrets.

| Field | Meaning |
|---|---|
| `host`, `port` | Listener. Only `127.0.0.1`, `localhost` or `::1` are accepted. |
| `companies[]` | One entry per Fortnox tenant: `id`, `name`, `tenantId`, `mode`, `scopes`. |
| `bots[]` | `id`, `sha256` of the API key, `enabled`, optional `companies` allowlist. |
| `rateLimit.perMinute` | Local budget per tenant. Default 300, matching Fortnox. |
| `tokenSkewMs` | Refresh this long before expiry. Default 300000 (5 min). |
| `auditPath` | JSON Lines read log. Default `logs/read-audit.jsonl`. |

Environment overrides: `FORTNOX_GATEWAY_CONFIG`, `FORTNOX_GATEWAY_PORT`.

## Credentials

Client id and secret come from the environment or the macOS Keychain, never
from a file in git:

```sh
# macOS Keychain (recommended)
security add-generic-password -U -s fortnox-gateway -a client_id -w 'YOUR_CLIENT_ID'
security add-generic-password -U -s fortnox-gateway -a client_secret -w 'YOUR_CLIENT_SECRET'

# or environment
export FORTNOX_CLIENT_ID=...
export FORTNOX_CLIENT_SECRET=...
```

Refresh tokens are stored per company as `<company-id>:refresh_token` in the
Keychain. On systems without the Keychain they fall back to
`.secrets/<company-id>.refresh` with mode 0600. `.secrets/` is gitignored.

### Connecting a company (authorization code flow)

1. `open http://127.0.0.1:4711/oauth/authorize/wd-clinic`
2. A Fortnox **system administrator** signs in and approves the scopes.
3. The callback stores the rotating refresh token. This is a one-time step per
   company, and again whenever the grant is revoked.

The flow uses PKCE (S256) and a random `state` that expires after 10 minutes.
Refreshes are single-flight and rotated tokens are persisted, so concurrent
requests cannot burn the refresh chain. A token is refreshed five minutes
before its 3600 s lifetime ends. When a grant really is dead the API returns:

```json
{ "error": { "code": "TOKEN_EXPIRED",
  "message": "Fortnox rejected the stored grant for WD Clinic AB (...). A Fortnox system administrator must authorize it again: open /oauth/authorize/wd-clinic." } }
```

### Service accounts (client credentials)

The Fortnox docs recommend client credentials for bots. Set
`"mode": "client_credentials"` and a numeric `tenantId` on a company. The
gateway sends `grant_type=client_credentials` with a `TenantId` header and
caches the 3600 s access token. No refresh token is involved.

## Allowed endpoints

Only `GET`. Paths may omit the `/3` prefix.

| Gateway path | Fortnox resource |
|---|---|
| `/fortnox/<company>/supplierinvoices` | Supplier invoices, with `filter`, `suppliernumber`, `fromdate`, `todate`, `lastmodified` |
| `/fortnox/<company>/supplierinvoices/<givenNumber>` | One supplier invoice |
| `/fortnox/<company>/supplierinvoicefileconnections` | File links for a supplier invoice |
| `/fortnox/<company>/supplierinvoicepayments` | Supplier invoice payments |
| `/fortnox/<company>/suppliers` | Suppliers |
| `/fortnox/<company>/vouchers` | Vouchers, optionally `/<series>/<number>` |
| `/fortnox/<company>/archive` | Archive files, e.g. `?fileid=...` |
| `/fortnox/<company>/companyinformation` | Company information, including `DatabaseNumber` (tenant id) |

Unknown query parameters are dropped. Unknown paths return `403
ENDPOINT_NOT_ALLOWED` before a token is fetched.

## Auth for bots

Every request needs one of:

```
X-Bot-Key: fng_...
Authorization: Bearer fng_...
```

Keys are compared by SHA-256 in constant time. `enabled: false` returns `403
BOT_DISABLED`. An optional `companies` array limits a bot to named tenants.

## Rate limits and backoff

- Local sliding window: 300 requests per minute per company. Over budget:
  `429 LOCAL_RATE_LIMIT` with `Retry-After`.
- Upstream `429`: up to three attempts, `Retry-After` when present, otherwise
  exponential backoff with jitter capped at 8 s.

## Audit log

One JSON line per proxied call:

```json
{"ts":"2026-12-13T18:04:11.512Z","bot":"invoice-bot","company":"wd-clinic","endpoint":"supplierinvoices","path":"/3/supplierinvoices","status":200,"rows":12,"ms":184}
```

The log contains no tokens, no query values and no invoice contents. Rotate or
archive it like any other access log.

## Security notes

- Binds to loopback only; a non-loopback `host` is rejected at startup.
- No write code exists: `PUT`, `PATCH` and `DELETE` appear nowhere, and `POST`
  appears in exactly one place, the OAuth token endpoint, which the protocol
  requires. `test/no-write-methods.test.js` fails the build if that changes.
- Bot keys are stored as SHA-256 hashes; the plaintext key is shown once.
- Secrets are read from the Keychain or environment, never from git.
- Responses pass through unchanged, including archive PDFs. The gateway does
  not cache or copy invoice contents.
- Anyone who can read the process memory or the Keychain item can read the
  tenant's data. Treat the Mac as the security boundary.

## Tests

```sh
npm test
```

Tests use a fake tenant, fake bot and mocked Fortnox responses. No real keys
and no network calls.

## Before real keys arrive

1. Register as a Fortnox developer and accept the Developer Agreement.
2. Create an integration with the scopes in the table above and a redirect URI
   of `http://127.0.0.1:4711/oauth/callback`. Private integrations do not need
   to be published.
3. Store `client_id` and `client_secret` in the Keychain (or environment).
4. For each company, have a system administrator authorize it and confirm the
   company has a license for the scoped resources.
5. Read `DatabaseNumber` from `/3/companyinformation` and put it in `tenantId`.
6. Run one real read per company, then confirm the audit log lists it.

Known gap: whether a Billo-delivered invoice produces supplier invoice file
connections can only be verified against a real tenant.

## License

MIT. See `LICENSE`.
