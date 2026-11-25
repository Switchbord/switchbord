# ingress — Meta webhook ingress Lambda (`sb12-ingress`)

ADR Q §3.4 (BORD-1110). API Gateway HTTP API (payload 2.0) → this Lambda →
raw body to S3 + C3 ingest message to SQS. No database in the ACK path; the
worker ingest consumer re-checks the signature with the tenant's own secret.

| Route | Behaviour |
|---|---|
| `POST /webhooks/meta`, `POST /webhooks/whatsapp` | body cap → `X-Hub-Signature-256` (fallback `X-Meta-Signature`) verified against every edge key → `PutObject webhook-raw/yyyy/mm/dd/<sha256>.json` → `SendMessage {s3Key, sha256, receivedAt, phoneNumberId}` → `200 {"ok":true}` |
| `GET` same paths | Meta verify handshake: `hub.mode=subscribe`, constant-time `hub.verify_token` match, `hub.challenge` `^[A-Za-z0-9_-]{1,128}$` → `200 text/plain` + `nosniff` |
| anything else | `404` |

Rejections: `401` (missing / malformed / bad signature; nothing stored), `413`
(body over the cap), `400` (verify handshake). AWS errors: `503 {"ok":false}`
(Meta retries; the PUT is idempotent by key).

## Lambda settings (Terraform, ADR Appendix A)

Runtime `nodejs22.x`, `arm64`, handler `handler.handler`, 256 MB, timeout 10 s.

| Env | Default | Meaning |
|---|---|---|
| `INGEST_RAW_BUCKET` | — | raw webhook bucket |
| `INGEST_QUEUE_URL` | — | `sb12-ingest` queue URL; its region is used for every client |
| `INGRESS_EDGE_KEYS_SECRET_ARN` | — | edge key set (`@repo/queue/edge-keys`) |
| `INGRESS_EDGE_KEYS_TTL_MS` | `300000` | key set cache; a bad signature can force one reload per 60 s per container |
| `INGRESS_MAX_BODY_BYTES` | `3145728` | body cap on decoded bytes |

## Build and package

```sh
pnpm --filter ingress build     # dist/handler.mjs (everything bundled, ESM, node22, minified)
pnpm --filter ingress package   # dist/sb12-ingress.zip + sha256-base64 (= filebase64sha256) + bytes
pnpm --filter ingress smoke     # runs the bundle against loopback fakes, egress blocked
```

The zip is deterministic (sorted STORED entries, mode 0644, MS-DOS time from
`SOURCE_DATE_EPOCH`, default 2000-01-01T00:00:00Z), so the same commit gives the
same `source_code_hash`.

## Logs (ADR Appendix B)

One JSON line per request: `event` (`ingress.accepted|rejected|error|challenge`),
`reason` on rejections, `source`, 12-hex `sha256` prefix, `bodyBytes`, matched
`edgeKey` id, `stage` + `errorName` on errors, `latencyMs`. Never the body,
signature, secrets, verify token, query string, phone ids or headers.

## R1 load tool

`node scripts/fake-meta-send.mjs --url <execute-api URL>/webhooks/meta --key-file <0600 file> --count 1000 --concurrency 8`
signs synthetic deliveries with a test edge key and prints latency
percentiles. `--dry-run` signs without sending. Production Switchbord hosts are
refused.
