# PostgREST bridge (`infra/aws/postgrest`, BORD-1108)

Two images that serve the Supabase REST API (`/rest/v1`) from Aurora, so supabase-js keeps working when
`DB_BACKEND=bridge` (ADR `impl/adr/data.md` §3.1, D1/D3/D6). Terraform for ECS, Cloud Map and API Gateway
is `infra/aws/foundation/postgrest.tf` (separate PR). Nothing here runs in production until R2.

| Image | ECR repository | Contents |
|---|---|---|
| `Dockerfile` | `sb12-postgrest` | Supabase's PostgREST **v14.18** build, pinned by index digest, plus the RDS eu-south-1 CA bundle (sha256-pinned) at `/etc/ssl/rds/eu-south-1-bundle.pem` |
| `Dockerfile.proxy` | `sb12-postgrest-proxy` | nginx 1.30.7 (stable-alpine, digest-pinned) with `nginx/` (config template + njs prefilter) |

Both Dockerfiles are COPY/ADD only (no `RUN`), so linux/arm64 builds on any host without emulation.

## Contract

- **Wire:** `${BRIDGE_URL}/rest/v1/<postgrest path>` with `Authorization: Bearer <bridge JWT>` and no `apikey`.
  supabase-js 2.104 keeps a base path, so `BRIDGE_URL=https://<api-id>.execute-api.eu-south-1.amazonaws.com/sb12`
  works unchanged. The worker uses `http://sb12-postgrest.sb12-vpc.internal:8080` inside the VPC.
- **Bridge JWT** (minted by `@repo/database/bridge`, PR P3): HS256 with the secret `sb12/postgrest/jwt-secret`,
  claims `iss=sb12-app`, `aud=sb12-bridge`, `role` ∈ {`service_role`, `authenticated`, `anon`}, `sub` = the
  `auth.users.id` UUID for `authenticated`, `iat`, `exp` (TTL 300 s by default). `auth.uid()` keeps reading
  `request.jwt.claims`, which PostgREST sets per transaction.
- **No anonymous access** (`PGRST_DB_ANON_ROLE` unset): browser code makes 0 PostgREST calls, and the bridge
  accepts no Cognito/JWKS token.
- **Task layout** (Fargate, ARM64, 0.25 vCPU / 0.5 GB): `proxy` listens on `:8080`; `postgrest` listens on
  `127.0.0.1:3000` with its admin server on `127.0.0.1:3001` (`/live`, `/ready`). Both containers share the task
  network namespace. Container health check (on `proxy`): `wget -q -O /dev/null http://127.0.0.1:3001/ready`.

### Proxy rules (`nginx/templates/bridge.conf.template`, `nginx/njs/sb12_bridge.js`)

| Rule | Behaviour | Why |
|---|---|---|
| Prefix strip | `/rest/v1/<path>?<query>` → `http://127.0.0.1:3000/<path>?<query>` (raw query, upstream keepalive 16) | Supabase's gateway does the same |
| Token prefilter | Before PostgREST: no token / non-Bearer → 401 PGRST302; `alg` ≠ HS256, wrong shape → 401 PGRST301; `exp` missing → 401; expired (30 s skew, as PostgREST) → 401 PGRST303; `aud` missing or ≠ `sb12-bridge` → 401 PGRST303; `role` outside the three → 401 PGRST303 | PostgREST v14 **accepts tokens without `aud` even with `jwt-aud` set** (docs, "aud validation"; measured), accepts tokens without `exp`, and lets a token become the login role itself (a role can always `SET ROLE` to itself; measured). Where PostgREST rejects too, the answer is PostgREST's own status, body, `WWW-Authenticate` and `Proxy-Status` |
| Repeated member names | A token whose header or payload repeats a member name in any object, at any depth (escapes decoded: `"r\u006fle"` is `role`) → 401 PGRST301 | PostgREST keeps the first of two equal names and JSON.parse the last, so the filter would check one claim while PostgREST runs with the other (measured for `role`, `aud`, `exp`: PostgREST alone answers 200) |
| safeupdate emulation | `DELETE`/`PATCH` whose query has no top-level filter → `400 {"code":"21000",…,"message":"DELETE requires a WHERE clause"}` (`UPDATE …` for PATCH), `Proxy-Status: PostgREST; error=21000`. `/rest/v1/rpc/*` exempt | Supabase's `authenticator` preloads `safeupdate`; Aurora has no such extension, so an unfiltered `.delete()` would wipe the table (measured RED below) |
| What counts as a filter | Parameters are separated on `&` and `;`, as PostgREST's http-types `parseQuery` does (`a;select=id` has no filter, `select=id;id=eq.1` has one). Any `key=value` whose key is not `select`, `columns`, `on_conflict`, `order`, `limit`, `offset`, and has no dot; dotted keys only when they end in `or`/`and` (logic trees). Parameters without `=` are ignored; an empty key or value is passed on (PostgREST answers PGRST100) | Each rule is pinned by the safeupdate oracle against real safeupdate (58 cases) |
| OpenAPI root | `GET /rest/v1/` → 404 PGRST126 (also `PGRST_OPENAPI_MODE=disabled`) | no schema disclosure |
| Other paths | everything outside `/rest/v1/` → 404 (`/rest/v1` too, instead of nginx's 301) | the admin server and Supabase's other APIs are not served |
| Non-canonical paths | a `/rest/v1/` request whose raw path does not decode to nginx's normalised `$uri` (`//t`, `/./t`, `/rpc/../t`, `/rpc/x/../../t`), or whose raw request target contains a `#` (`?id=eq.1#`, `?tag=eq.a#&id=eq.1`, `?#id=eq.1`) → 404 PGRST125, after the token checks and before the safeupdate rule | nginx merges `//` and resolves dot segments before the filter and the proxy; PostgREST given such a raw path answers 404 PGRST125 without SQL, so the bridge answers the same (status, body, `Proxy-Status`). nginx also ends `$uri` and `$args` at a raw `#` and would forward a truncated query (`?tag=eq.a#&id=eq.1` would run as `?tag=eq.a`), while PostgREST reads `#` as data, so the rows could differ from Supabase's. A raw `#` is not valid in a request target; supabase-js sends `%23`, which passes |
| `/healthz` | 200 from nginx itself (not logged) | proxy liveness only |
| Access log | one JSON line: time, method, `$uri` (**no query string**), status, bytes, request/upstream time, upstream status, reject reason, `X-Amzn-Trace-Id`; never a header value | filters can hold phone numbers |
| Error log | `crit` only | nginx error lines quote the request line, query string included |
| gzip | `application/json` (+ PostgREST vnd types, CSV) ≥ 1 KB, `gzip_proxied any` | Supabase compresses; API Gateway HTTP API does not |
| Limits | `client_max_body_size 10m`, `proxy_read_timeout 65s`, connect 5 s | API Gateway's 10 MB payload limit; service_role `statement_timeout` is 60 s |
| Headers | request `Prefer`, `Range`, `Accept-Profile`, `Content-Profile` and response `Content-Range`, `Preference-Applied`, `Location` pass unchanged (`proxy_redirect off`) | parity cases cover each |

Known precedence difference: the prefilter cannot check the signature (the secret stays in the `postgrest`
container only). A token with a wrong signature **and** a bad claim gets the claim error, and an unfiltered
DELETE/PATCH with a well-formed but forged token gets the 400 instead of PostgREST's 401. Neither reaches the
database.

### PostgREST settings (`postgrest.env.example`; ECS sets the same values)

Names checked against the PostgREST v14 configuration reference. `*` = confirm against production at R1.

| Setting | Value | Reason |
|---|---|---|
| `PGRST_DB_URI` | `postgres://authenticator@<aurora writer>:5432/switchbord?sslmode=verify-full&sslrootcert=/etc/ssl/rds/eu-south-1-bundle.pem&application_name=sb12-postgrest` | password from `PGPASSWORD` (secret `sb12/postgrest/db-password`), never in the URI; TLS verified (the test shows no plaintext fallback) |
| `PGRST_DB_SCHEMAS`* | `public,storage,graphql_public` | `supabase/config.toml` parity. PostgREST ≥ 13 **refuses to load the schema cache if a listed schema is missing**, so the R1 restore must contain all three (and `extensions`) |
| `PGRST_DB_EXTRA_SEARCH_PATH` | `public,extensions` | Supabase parity (extensions live in `extensions`) |
| `PGRST_DB_MAX_ROWS`* | `1000` | Supabase default: unbounded selects cap at 1000 today |
| `PGRST_DB_ANON_ROLE` | unset | no anonymous access |
| `PGRST_JWT_SECRET` | secret `sb12/postgrest/jwt-secret` | HS256, ≥ 64 random bytes |
| `PGRST_JWT_AUD` | `sb12-bridge` | rejects other audiences (the proxy rejects a missing one) |
| `PGRST_DB_POOL` / `PGRST_DB_POOL_ACQUISITION_TIMEOUT` | `10` / `10` | ≤ 20 connections for 2 tasks |
| `PGRST_DB_CHANNEL_ENABLED` | `true` | `NOTIFY pgrst` schema reload (keeps Aurora awake while a task runs) |
| `PGRST_SERVER_TIMING_ENABLED` | `true` | R1 latency split (database vs network/gateway) |
| `PGRST_OPENAPI_MODE` / `PGRST_DB_PLAN_ENABLED` | `disabled` / `false` | no schema or plan disclosure |
| `PGRST_LOG_LEVEL` | `error` | no request logging (filters) |
| `PGRST_SERVER_HOST` / `PGRST_SERVER_PORT` / `PGRST_ADMIN_SERVER_PORT` | `127.0.0.1` / `3000` / `3001` | only the proxy reaches PostgREST; the admin server inherits the host |

### PostgREST version: v14.18, not production's v14.4

Supabase production runs v14.4. The bridge moves to the latest 14.x patch for one security fix, read in the
upstream changelog (14.5–14.18) and confirmed in the binaries:

- **14.17, "JWT validation uses wrong current time due to a bug in auto-update"** (PostgREST #5159, v14 backport
  #5164; root cause yesodweb/wai #1102, a missing memory barrier): request threads can read a stale cached clock,
  so `exp`/`nbf`/`iat` are checked against the wrong time. For an internet-reachable endpoint whose replay control is
  a 300 s token lifetime, that matters. `strings bin/postgrest`: v14.4 embeds `auto-update-0.2.6`, v14.18
  `auto-update-0.2.7` (the fix).
- 14.18 then fixed the remaining sporadic "PGRST303 JWT issued at future" (#5196), which would hit freshly minted tokens.

Behaviour deltas 14.5–14.18 (none touches the parity set): 14.6 narrows the fuzzy "Perhaps you meant …" hint on
unknown tables/functions (#4675; recorded by the suite as `version_deltas`); 14.8 OpenAPI integer formats (OpenAPI is
disabled); 14.10 fewer pool flushes on schema reload; 14.11 uppercase role names log in, LISTEN channel self-recovers;
14.13 `PGRST000` message text, `work_mem` set on a role no longer fails requests; 14.14–14.16 admin server no longer
dies silently (our health check depends on it); the rest are log-only. Parity is measured **v14.4 stock vs v14.18
bridge**: 0 differences. v16 is a new major (config-incompatible `jwt-role-claim-key` syntax); 14.x keeps
Supabase's major.

Index digests (2026-11-18): v14.18 `sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf`,
v14.4 `sha256:00c1ec8a9339f52a7e765cb3bd3ab5b001f0b5dd954cfb69b43b9de494a9a0aa`. `--postgrest-base` (tests only) can
build the bridge on another digest; `build-and-push.sh` always uses the pinned default.

## Tests (`test/`, local only)

```sh
PG_HARNESS_NAME=sb-w3d2 PG_HARNESS_PORT=55521 PG_HARNESS_REST_PORT=55522 \
PG_HARNESS_REST_IMAGE=public.ecr.aws/supabase/postgrest:v14.4 \
BRIDGE_TEST_PORT=55523 BRIDGE_TEST_RED_PORT=55524 \
  bash infra/aws/postgrest/test/run.sh            # ~2 min; evidence JSON path printed
```

`run.sh` starts (or reuses) the T1 harness: the Supabase Postgres image with every migration, and the stock
PostgREST v14.4 connected as Supabase's `authenticator` (safeupdate preloaded) = the Supabase reference. It loads
`test/fixtures.sql` (synthetic tables, two FKs between the same pair for PGRST201, an RLS table on `auth.uid()`),
creates a bridge login role like Aurora's `authenticator` (LOGIN NOINHERIT, member of anon/authenticated/service_role,
**no safeupdate**), builds both images and starts them like the Fargate task (the proxy owns the network namespace,
PostgREST joins it with the settings above). `test/nginx-plain.conf` (a bare prefix strip) runs alongside as the
RED control. `test/bridge_parity.py` then checks:

| Check | Result (2026-11-25) |
|---|---|
| Parity, stock vs bridge (status, body, Content-Range, Preference-Applied, Location, Content-Type, Proxy-Status, DB state after writes): embeds incl. ambiguous PGRST201 (300) and `!inner`, `single()` 0/n rows PGRST116 (406), `count=exact/planned/estimated` with `Range`, 416, HEAD count, upsert merge/ignore-duplicates, `return=headers-only` Location, 409, `Content-Profile`/`Accept-Profile`, RPC POST/GET/count, DELETE/PATCH on `/rpc`, filtered PATCH/DELETE, RLS as `authenticated` | **42 cases, 0 differences** |
| safeupdate oracle: 58 DELETE/PATCH requests, each run on both targets from the same reset rows: 45 query shapes, 5 with `;` separators (`a;select=id`, `select=id;id=eq.1`, `x;y=eq.1`) and 8 on the raw paths `//t`, `/./t`, `/rpc/../t`, `/rpc/x/../../t` | **0 differences** (bridge), rows unchanged wherever Supabase refuses; **RED: 31 cases lose rows** through the plain prefix strip (`DELETE /bridge_parity_items` → 204 and 6 → 0 rows, where Supabase answers 400 21000) |
| Raw `#` in the request target: 6 requests, DELETE and PATCH `{"tag":"z"}` on `?id=eq.1#`, `?tag=eq.a#&id=eq.1`, `?#id=eq.1`, sent verbatim (`http.client`; urllib drops what follows a `#`), rows reset before each | **all 6 refused (404 PGRST125), rows unchanged**. Without the rule, 4 of them answered 204 and changed rows |
| JWT negatives (37): alg none, RS256/HS384/HS512 header confusion, wrong secret, wrong/missing/null aud, aud array, expired, missing exp, no token, empty/garbage/2- and 4-part tokens, Basic scheme, missing role, roles postgres, rds_superuser, authenticator, pg_read_all_data, supabase_admin, "" and the login role itself; 10 tokens that repeat a member name (`role` ×4 incl. an escaped name and the login role first, `aud` ×2, `exp` ×2, the header's `alg`, a nested object) | **all 401**; PostgREST's exact answer where it rejects too. **RED: PostgREST alone answers 200** for missing aud, null aud, missing exp, the login role itself and all 10 repeated-member tokens. Positive controls (200): equal names in different objects, JSON punctuation inside strings |
| Paths | `/rest/v1/`, `/rest/v1`, `/`, `/auth/v1/…`, `/storage/v1/…`, `/ready`, `/live`, `/rest/v1/../ready`, `/rest/v2/…` → 404; `/healthz` → 200 |
| gzip / body limit | 7 890-byte JSON → 967 bytes gzip, decodes to the reference bytes; < 1 KB not compressed; 10.5 MiB body → 413 |
| Rendered config, health check | `nginx -T` has the limits/timeouts/keepalive/upstream; the ECS health-check command exits 0 |
| Access log | every line JSON, 0 lines with a query string, token or the canary filter value; stderr clean |
| Image | CA bundle in the image matches the pinned sha256 (3 certificates); `sslmode=verify-full` against a server without TLS refuses to connect ("server does not support SSL, but SSL was required") |

Builds (no push): `infra/aws/postgrest/build-and-push.sh <sha> --no-push [--platform linux/amd64]`.

## Build and push (controller, after merge)

```sh
AWS_PROFILE=switchbord-lab infra/aws/postgrest/build-and-push.sh <git-sha>   # last 2 lines: image URIs
```

Fresh detached worktree of the commit (refuses a dirty one), linux/arm64, both images tagged with the full SHA,
pushed to `sb12-postgrest` and `sb12-postgrest-proxy` (immutable tags: an existing tag is reported, not rebuilt).

## R1: start, smoke, stop (controller)

Prerequisites: `postgrest.tf` applied (desired 0), P1's compat SQL and `set-authenticator-password.sh` run on the R1
restore, images pushed for `<sha>`.

1. **Secrets** (values never on a command line or in Terraform):
   `umask 077; od -An -N64 -tx1 /dev/urandom | tr -d ' \n' > $E/jwt` then
   `aws secretsmanager put-secret-value --secret-id sb12/postgrest/jwt-secret --secret-string file://$E/jwt`; the same
   value becomes `BRIDGE_JWT_SECRET` (preview-scoped) for app/api and in the worker env. `sb12/postgrest/db-password`
   is written by P1's `set-authenticator-password.sh` flow. Delete the files.
2. **Start:** plan from `infra/aws/foundation` with `-var postgrest_image_tag=<sha> -var postgrest_desired_count=1`,
   review (`review_plan.py --allow-noop` plus the expected updates), apply that plan.
3. **Smoke:** `AWS_PROFILE=switchbord-lab python3 infra/aws/postgrest/smoke.py "$(terraform output -raw postgrest_bridge_url)"`
   → 5 PASS lines (service_role read 200 with `Server-Timing`, no token 401, no aud 401, unfiltered DELETE 400 21000
   from the proxy, OpenAPI root 404). Then the 30 s / 10 MB check in the API Gateway access log
   (`/sb12/postgrest/apigw`: `integrationLatency`, `responseLength`).
4. **Stop:** the same plan with `-var postgrest_desired_count=0`. Emergency: `aws ecs update-service --cluster sb12
   --service sb12-postgrest --desired-count 0`, then re-plan with 0. A running task keeps Aurora awake (pool + LISTEN).

## R1 preview-deployment latency test (ADR §3.6, controller)

Needs the bridge on the R1 restore and preview-scoped env on **both** previews: `DB_BACKEND=bridge`, `BRIDGE_URL`,
`BRIDGE_JWT_SECRET`, `DB_BRIDGE_TIMING=log`, `VAULT_BACKEND=supabase`.

1. Two preview deployments of the same commit of `switchbord-app` (and `switchbord-api`): `regions: ["dub1"]` and
   `regions: ["fra1"]` (throwaway branch `vercel.json`, never merged). Supabase Auth unchanged (same user ids as the
   restore).
2. Warm up with 5 loads, then 30 authenticated loads each of `/inbox`, the conversation list, thread open (read and
   unread) and envelope refresh, from an Italian client and from an eu-south-1 probe. Collect `Server-Timing`
   (`total`, `sb-calls`, `sb-waves`, `sb-busy`), `[inbox-server-timing]` and `[db-bridge-timing]` lines, and
   `integrationLatency`/`responseLatency` from the API Gateway access log.
3. Report p50/p95 per route and region; derive the per-wave network cost, the gateway overhead
   (`responseLatency − integrationLatency`) and the cold-connection share.
4. Decision rule: fra1 at R2 if `/inbox` p50 improves ≥ 100 ms and no route regresses > 10 %; re-evaluate an ALB if
   the gateway overhead p50 > 5 ms. Send-path latency with KMS is measured from the worker.
