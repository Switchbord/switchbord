# Switchbord v1.2 AWS infrastructure (`infra/aws`)

Terraform for the Switchbord v1.2 move to AWS Milan (Linear BORD-1106 A1; foundations for
A2 Aurora, A3 ECS, A4 media). This root runs in the **lab account** until the production
account exists (owner decision 2).

| Boundary | Value |
|---|---|
| Account | `311011099108` (CLI profile `switchbord-lab`) |
| Region | `eu-south-1` only. The organisation SCP denies every other region. IAM and STS are global. |
| Names | Every resource is `sb12-*` (or `sb12` / `sb12/...` / `/sb12/...`) |
| Never touch | the `sb2-staging` stack and its `sb2-tfstate-*` bucket, Organizations/SCP, budgets, account settings, or anything this code did not create |

## Layout

```
infra/aws/
  toolchain.json                 Terraform 1.11.4 + SHA-256 pins, AWS provider 6.21.0
  scripts/install_terraform.py   checksum-verified Terraform install
  scripts/bootstrap_state_bucket.sh  one-time CLI bootstrap of the state bucket
  scripts/review_plan.py         fail-closed review of `terraform show -json` plans
  scripts/test_review_plan.py    fixture tests for review_plan.py
  scripts/readback.py            post-apply AWS CLI read-back against the spec
  scripts/price_inventory.py     monthly cost estimate from AWS public offer files
  scripts/build-and-push-worker.sh   build Dockerfile.worker at one commit and push it to ECR (A3)
  scripts/deploy-worker-image.sh     roll the worker service to one ECR image (CI and by hand)
  scripts/review_worker_plan.py  fail-closed review of plans that touch the worker service (A3)
  scripts/readback_worker.py     post-apply read-back of the worker service (A3)
  foundation/                    the foundation root module (S3 backend)
```

## 1. Toolchain

```sh
python3 infra/aws/scripts/install_terraform.py --dest ~/.local/bin   # refuses on checksum mismatch
terraform version                                                    # 1.11.4
```

The pins in `toolchain.json` come from HashiCorp's `terraform_1.11.4_SHA256SUMS`.
`foundation/versions.tf` pins the same versions, and `foundation/.terraform.lock.hcl` pins the provider hashes.

## 2. Bootstrap: state bucket (once)

Terraform cannot create the bucket that holds its own state, so the AWS CLI does:

```sh
AWS_PROFILE=switchbord-lab infra/aws/scripts/bootstrap_state_bucket.sh
```

- Bucket `sb12-tfstate-311011099108-eu-south-1`: SSE-S3, versioning, all four public access blocks, `BucketOwnerEnforced`, TLS-only bucket policy.
- The script is idempotent: re-running it re-applies the settings and prints a read-back.
- Locking uses S3-native lock files (`use_lockfile = true`). There is no DynamoDB table.
- The bucket is not managed by Terraform. Do not delete it. Its object versions are the state history.

## 3. Foundation root

```sh
cd infra/aws/foundation
export AWS_PROFILE=switchbord-lab AWS_REGION=eu-south-1
E=/root/sb12-infra-evidence            # 0700, outside git
terraform init -input=false
terraform fmt -check -recursive .. && terraform validate
terraform plan -input=false -out=$E/foundation.tfplan
terraform show -json $E/foundation.tfplan > $E/foundation-plan.json
python3 ../scripts/review_plan.py $E/foundation-plan.json --summary-out $E/foundation-plan-review.json
terraform apply -input=false $E/foundation.tfplan        # only the reviewed binary plan
terraform output -json > $E/outputs.json
python3 ../scripts/readback.py $E/outputs.json $E/foundation-readback.json
```

Guards:
- The backend and the provider both use `allowed_account_ids = ["311011099108"]`.
- `terraform_data.boundary_guard` fails the plan if the account, the region (`eu-south-1`) or the workspace (`default`) is wrong.
- `review_plan.py` accepts creates only by default:
  - `--allow-noop` allows no-ops.
  - `--allow-update-address ADDR` allows an in-place update, one address per flag.
  - Deletes never pass, except the restore host's with `--allow-restore-host-delete` and the Vercel media access slice's with `--allow-vercel-media-delete` (section 7).
  - Re-creating the host needs `--allow-restore-host-create`.
  - Web-identity trust must be exact: an allowlisted OIDC issuer and audience, and `StringEquals` on `aud` and `sub` with no `*` or `?` (section 7).
  - Fixture tests: `python3 infra/aws/scripts/test_review_plan.py` (stdlib only).
- **One state, several slices.**
  - The state also holds the BORD-1108 worker service (`worker_service.tf`, `worker_monitoring.tf`, PR #1611).
  - Plan only from a tree that contains every file of this root. A plan from an older branch would destroy the resources that tree lacks; `review_plan.py` rejects those deletes.
  - Pass the running `worker_*` values (see that slice's notes).
- `prevent_destroy` covers the Aurora cluster and both data buckets. Aurora also has `deletion_protection`, and the buckets have `force_destroy = false`.

### Resources (names are a contract; other slices rely on them)

| Resource | Name / settings |
|---|---|
| VPC | `sb12-vpc` 10.42.0.0/16. DNS support and hostnames on. |
| Subnets | Public `sb12-public-a` 10.42.0.0/20 and `sb12-public-b` 10.42.16.0/20. Private `sb12-private-a` 10.42.128.0/20 and `sb12-private-b` 10.42.144.0/20. AZs eu-south-1a/b. No automatic public IPs. |
| Routing | `sb12-igw`. Route table `sb12-public` sends 0.0.0.0/0 to the IGW. `sb12-private` has the local route only. **No NAT gateway.** |
| Security groups | `sb12-worker`: no ingress, all egress. `sb12-restore`: no ingress, all egress. `sb12-aurora`: TCP 5432 from those two groups only, no egress. The VPC default SG has no rules. |
| Media bucket | `sb12-media-311011099108-eu-south-1`: private, all BPA, SSE-S3, versioning, TLS-only policy. CORS allows GET/PUT/HEAD from `https://app.switchbord.ai` and `http://localhost:3000`. Noncurrent versions expire after 30 days; incomplete multipart uploads abort after 7 days. |
| Backups bucket | `sb12-backups-311011099108-eu-south-1`: same baseline, never public. Objects under `supabase/` move to GLACIER_IR after 30 days. Noncurrent versions expire after 30 days, and expired delete markers are removed. The bucket policy also denies every principal outside the account, and denies object deletion (`s3:DeleteObject*`) to everyone except `backups_admin_role_arns` (default `SwitchbordLabBootstrap`). |
| ECR | `sb12-worker`: immutable tags, scan on push, AES256, keeps the last 20 images. |
| ECS | Cluster `sb12`, Container Insights off. Log group `/sb12/worker`, 30-day retention. |
| Secret | `sb12/worker/env`: **created empty** (no version in Terraform). |
| IAM | `sb12-worker-exec`: ECR pull on `sb12-worker`, logs on `/sb12/worker`, GetSecretValue on `sb12/worker/env`. `sb12-worker-task`: S3 Get/Put/Delete/List on the media bucket only. `sb12-restore` (with its instance profile, only while `restore_host_enabled`): AmazonSSMManagedInstanceCore, read on the backups bucket, GetSecretValue on the Aurora master secret only. |
| Aurora | Cluster `sb12-aurora`, writer `sb12-aurora-writer` (db.serverless). Aurora PostgreSQL 17.11. 0–4 ACU, auto-pause after 600 s. Private subnets (`sb12-aurora` subnet group), encrypted, deletion protection, 7-day backups, tags copied to snapshots, RDS-managed master secret, Performance Insights off, Data API off. |
| Vercel media access | OIDC provider `https://oidc.vercel.com/switchbord` and role `sb12-vercel-media` (object Get/Put/Delete on the media bucket only, for switchbord-app and switchbord-api Production). See section 7. |
| Restore host | `sb12-restore`: t4g.small, AL2023 arm64, public subnet a with a public IP, no ingress, IMDSv2 required, 150 GB gp3 encrypted root. The first boot installs `postgresql17` and `zstd`. Gated by `restore_host_enabled`, which defaults to **`false`** since the Aurora restore rehearsal. The host, its role and its instance profile were removed on 2026-11-16. |

Decisions:
- **Engine 17.11.** This is the latest PG 17 minor that `describe-db-engine-versions` returned in eu-south-1 on 2026-11-16. It supports Serverless v2 min 0 ACU (`ServerlessV2FeaturesSupport.MinCapacity = 0`). Supabase production runs 17.6: same major, so a dump restores without a major upgrade.
- **Master username `postgres`.** It matches the owner role in Supabase dumps, so ownership statements restore as written. The password exists only in the RDS-managed secret.
- **Min 0 ACU is for the lab only.** Production should use at least 0.5 ACU (A2). A paused writer takes about 15 s or more to resume on the first connection.

## 4. Consuming the foundation

- **IDs and endpoints.** Run `terraform -chdir=infra/aws/foundation output -json`. It returns non-secret values only: ARNs, ids, endpoints, subnet and SG ids.
- **Worker env.** Write a JSON object to a 0600 file without echoing it. Then run `aws secretsmanager put-secret-value --secret-id sb12/worker/env --secret-string file://<file>` and delete the file. Never pass values on the command line or through Terraform.
- **Restore host.**
  - Open a shell with `aws ssm start-session --target <restore_host.instance_id>`. No SSH, no ingress.
  - On the host, read the master secret through the instance role (`aws secretsmanager get-secret-value --secret-id <aurora.master_user_secret_arn>`) straight into `PGPASSWORD`. Never print it.
  - Connect to `<aurora.endpoint>:5432` with `sslmode=require`.
- **Restore host lifecycle.** The switch is the committed default of `restore_host_enabled`, never a `-var`. A `-var` lasts for one plan, and the next routine plan would bring the host back.
  - Bring it back for another restore:
    1. In a PR, set `default = true`.
    2. Plan with no `-var`.
    3. Review with `review_plan.py … --allow-noop --allow-restore-host-create`.
    4. Apply that plan.
  - Remove it afterwards:
    1. In a PR, set `default = false`.
    2. `terraform plan -input=false -out=$E/remove-restore.tfplan`
    3. Review with `review_plan.py … --allow-noop --allow-restore-host-delete`. Only the host, its role, its inline policy, its instance profile and the SSM attachment may be deleted.
    4. Apply that plan, then merge the PR.
- **Backups bucket deletes.**
  - Only `backups_admin_role_arns` may delete objects, versions or object tags.
  - Lifecycle expiry still runs, because S3 itself performs it.
  - Nobody can be locked out:
    - the deny covers object deletion only;
    - the admin role keeps every right;
    - the account root user can always delete or replace a bucket policy.
  - Extend the exception list in code, through a reviewed plan.
  - `readback.py` proves the policy with IAM policy simulations: admin delete allowed, other-role delete denied, other-role read allowed, outside-account and non-TLS requests denied.
  - Glacier IR bills at least 90 days and 128 KB per object, so an object deleted or expired earlier still pays the remainder.
- **Aurora and S3 import.** Private subnets have no route to S3. If Aurora must use `aws_s3` import/export, add a (free) S3 gateway endpoint first.

## 5. Cost (eu-south-1 list prices, public offer files, 2026-11-16)

| Scenario | USD / month |
|---|---|
| Idle with the restore host running (Aurora paused, 20 GB DB, 20 GB dump in S3 Standard) | 36.14 |
| Idle after the restore host is removed (dump in Glacier IR) | 4.23 |
| Light use (120 ACU-h, 70 GB S3, 5 GB logs, restore host on) | 63.80 |
| Aurora pinned at the 4 ACU maximum all month | 442.27 |

The restore host was removed on 2026-11-16, so the current idle floor is the second row. The BORD-1108 alarms add about 0.20.

Unit prices:
- Aurora: 0.14 per ACU-hour, 0.116 per GB-month, 0.23 per million I/O.
- t4g.small: 0.0192 per hour. gp3: 0.0924 per GB-month. Public IPv4: 0.005 per hour.
- S3 Standard: 0.024 per GB-month. S3 Glacier IR: 0.005 per GB-month.
- ECR: 0.10 per GB-month. Secrets Manager: 0.40 per secret.
- Logs: 0.60 per GB ingested, 0.032 per GB-month stored.

Re-run `scripts/price_inventory.py` for the source hashes and SKUs. The ACU maximum caps Aurora compute only; it is not a spend cap.

## 6. Worker service (A3, BORD-1108)

`foundation/worker_service.tf` and `foundation/worker_monitoring.tf` add the v1 worker to the
same root and state. With the defaults, nothing runs.

| Resource | Settings |
|---|---|
| Task definition `sb12-worker` | Fargate, `X86_64` (images are built on linux/amd64), 0.5 vCPU / 1 GB, roles `sb12-worker-exec` / `sb12-worker-task`, awslogs to `/sb12/worker` (prefix `worker`, non-blocking), `stopTimeout` 120, init process on, no ports. `skip_destroy`: earlier revisions stay registered for rollback. |
| Secrets | Each name in `worker_secret_keys` is injected as `valueFrom = <sb12/worker/env ARN>:<KEY>::`. Only the ARN is in Terraform. A key missing from the secret stops the task from starting. |
| Environment | `worker_env`: non-secret values only (names and values are validated). Storage follows the BORD-1109 contract (PR #1605): `STORAGE_DRIVER=aws_s3`, `STORAGE_REGION=eu-south-1` and `STORAGE_BUCKET` = the media bucket. Logical buckets are key prefixes inside it. `STORAGE_PRIVATE_MEDIA` is explicit (`"false"` today) and flips together with app and api. `STORAGE_BUCKET_*` stays unset (the code defaults, as on app and api). Endpoint, public URL, path style and static keys are rejected. S3 is reached through the task role (default credential chain). Until the flip, the worker writes canonical private S3 URLs that only `/api/media` can serve. |
| Service `sb12-worker` | Cluster `sb12`, `desired_count = worker_desired_count` (default 0, max 1), public subnets with a public IP (no NAT), SG `sb12-worker`, min 0 % / max 100 % (the old task stops before the new one starts), circuit breaker with rollback, AZ rebalancing off, no ECS exec, managed tags propagated from the service. |
| Alarms | `sb12-worker-running-tasks`: fewer tasks than desired. RunningTaskCount needs Container Insights (off on `sb12`), so it uses the SampleCount of the service's `AWS/ECS CPUUtilization`; desired 1 and no samples for 5 min raise it. `sb12-worker-error-logs`: metric filter `sb12-worker-error-lines` counts lines with `level":"error` into `sb12/worker ErrorLogLines`; it fires at `worker_error_log_threshold` lines per 5 min. No SNS topic: set `worker_alarm_actions` to notify. |

Image and filesystem notes:
- **No image for main yet.** `Dockerfile.worker` at af4517b does not build: `node:25-bookworm-slim` ships no corepack, so `RUN corepack enable` exits 127. The default `worker_image` (`sb12-worker:af4517b…`) is therefore absent from ECR, and a start that keeps the default fails at image pull. PR #1608 (BORD-1089) moves to `node:22` and builds.
- **`readonlyRootFilesystem` is off by default.** Fargate creates a `/tmp` task-storage mount as root:root 0755 unless the image declares `VOLUME ["/tmp"]`. The PR #1608 image runs as `USER node`, so tsx then fails with `EACCES mkdir /tmp/tsx-1000`. This was reproduced locally with `docker run --read-only` and a root-owned 0755 `/tmp`. Set `worker_readonly_root_filesystem = true` once the image declares that volume.

### Build and push an image

```sh
AWS_PROFILE=switchbord-lab infra/aws/scripts/build-and-push-worker.sh <git-sha>   # last stdout line = image URI
```

- The script builds from a fresh detached `git worktree` of the commit and refuses a dirty one. It never uses your working tree.
- It builds for `linux/amd64`, tags with the full 40-character SHA and pushes with `aws ecr get-login-password` into a throwaway `DOCKER_CONFIG`.
- The commit must be on a remote branch (`--allow-unpushed` overrides). `--no-push` builds only.
- ECR tags are immutable, so an existing tag is reported and not rebuilt.

### Deploys from CI (every push to main)

`.github/workflows/worker-image.yml` runs on every push to `main` that changes an input of `Dockerfile.worker`. The paths filter lists them: `apps/worker`, the ten workspace packages the Dockerfile copies, the lockfile and workspace manifest, and `tsconfig.json`. The root `package.json` is left out: every release bumps its version, and its dependencies show up in the lockfile. Actions are pinned to commit SHAs. It can also be run by hand on `main` (Actions → Worker image → Run workflow). Each run:

1. Assumes `sb12-github-worker-deploy` through GitHub OIDC (`foundation/github_worker_deploy.tf`). There are no stored AWS keys. Only runs on `refs/heads/main` of `Switchbord/switchbord` can assume the role. It can:
   - push to `sb12-worker` in ECR;
   - register `sb12-worker` revisions;
   - point the `sb12-worker` service at a `sb12-worker` revision (never enabling ECS Exec);
   - pass the two worker roles to ECS.

   It cannot create, delete or `run-task` anything. IAM cannot stop it from changing the service's desired count or percentages; the script refuses to run unless they are at most 1 and 0 %/100 %, and it changes only the task definition.
2. Skips the run if the service already runs a newer commit, e.g. on a re-run of an old workflow run.
3. Builds `Dockerfile.worker` for `linux/amd64` and pushes `sb12-worker:<commit sha>`, unless that tag already exists (tags are immutable).
4. Runs `scripts/deploy-worker-image.sh <image>`:
   - It clones the revision the service runs now, changing the image only. If a newer registered revision that is not running differs in more than the image, it logs a warning naming the fields and never deploys that revision.
   - It refuses unless the service still pins ECS/ROLLING, min 0 % / max 100 % and the circuit breaker.
   - It registers the revision, updates the service and waits for the rollout to complete. The job fails if ECS rolls back.

Deploys run one at a time, and the newest queued commit wins. The old task drains its in-flight jobs on SIGTERM before the new one starts.

By hand, with the same guarantees: `infra/aws/scripts/build-and-push-worker.sh <sha>`, then `AWS_PROFILE=switchbord-lab infra/aws/scripts/deploy-worker-image.sh <uri>`.

**Terraform after a CI deploy.** CI moves the service to revisions Terraform did not register. Before any plan of this root, pin `worker_image` (in `worker.auto.tfvars`) to the image the service runs:

```sh
aws ecs describe-task-definition --task-definition "$(aws ecs describe-services --cluster sb12 \
  --services sb12-worker --query 'services[0].taskDefinition' --output text)" \
  --query 'taskDefinition.containerDefinitions[0].image' --output text
```

- With a stale pin, the plan moves the service back to the old image. `review_plan.py` fails that unexpected `aws_ecs_service.worker` update, so it never applies silently.
- With the current pin, Terraform registers an identical revision and moves the service to it: one worker restart.
- A `worker_env` or secret-key change made through Terraform is rolled out by that apply: Terraform registers the revision and moves the service to it. Later CI deploys copy it, because they clone the running revision.

### Start, deploy, stop

Fill `sb12/worker/env` first (section 4) with every key in `worker_secret_keys`. Before the first start, confirm that no other copy of the worker runs anywhere (Railway deleted or scaled to 0). ECS max 100 % only prevents overlap inside this service. Never `aws ecs run-task` the `sb12-worker` family. Then, from `infra/aws/foundation`:

```sh
export AWS_PROFILE=switchbord-lab AWS_REGION=eu-south-1 E=/root/sb12-infra-evidence
IMAGE=<uri printed by build-and-push-worker.sh>
terraform plan -input=false -var "worker_image=$IMAGE" -var worker_desired_count=1 \
  -var 'worker_health_check={command=["CMD","node","/app/apps/worker/healthcheck.mjs"]}' \
  -out=$E/worker-start.tfplan                         # the health check is required at desired 1
terraform show -json $E/worker-start.tfplan > $E/worker-start-plan.json
python3 ../scripts/review_worker_plan.py $E/worker-start-plan.json --mode update --expect-desired 1 \
  --summary-out $E/worker-start-review.json
terraform apply -input=false $E/worker-start.tfplan
terraform output -json > $E/worker-start-outputs.json
python3 ../scripts/readback_worker.py $E/worker-start-outputs.json $E/worker-start-readback.json \
  --expect-desired 1 --wait-seconds 300
```

- **Every later plan of this root** must pass the same `worker_*` values. Otherwise it reverts the worker to the defaults: image af4517b and 0 tasks. Copy `foundation/worker.auto.tfvars.example` to `worker.auto.tfvars` (gitignored) to pin them.
- **No overlap, by construction and by review.** The service pins the ECS deployment controller, the `ROLLING` strategy, `REPLICA` scheduling and min 0 % / max 100 %. `review_worker_plan.py` and `readback_worker.py` both reject other controllers (`EXTERNAL`, `CODE_DEPLOY`), other strategies (`BLUE_GREEN`, `LINEAR`, `CANARY`) and lifecycle hooks. Any of those would run two revisions at once.
- **Health check.** `worker_desired_count = 1` without `worker_health_check` fails the plan (precondition) and the review. Without a health check, the circuit breaker counts a task that reached RUNNING as healthy.
- **First start.** If the first revision fails to start, the circuit breaker rolls back to the revision that was live before (today the af4517b image, absent from ECR). The service then stays at 0 running: fail-safe, but no recovery. After any ECS rollback the next plan shows service drift and the review fails it. The read-back also fails, on `svc.task_definition`. Stop (below), fix the image, then deploy again.
- **Storage flip.** Change `STORAGE_PRIVATE_MEDIA` (and `STORAGE_LEGACY_PUBLIC_URLS`, if app and api set it) in the same rollout as app and api; see the PR #1605 switch sequence. The worker needs an image built from main at `ce97a8d5` or later, which knows `aws_s3`.
- **Deploy a new image:** CI does this on every push to main (above). Through Terraform, use the same flow with the new `IMAGE`. The plan registers a new revision and updates the service. ECS stops the old task, then starts the new one. The circuit breaker rolls back a revision whose tasks fail to start.
- **Stop (rollback):** the same flow with `-var worker_desired_count=0`. Review with `--expect-desired 0`, then read back with `--expect-desired 0`. The read-back ignores tasks that ECS still lists as STOPPED.
- **Emergency stop, outside Terraform:** `aws ecs update-service --cluster sb12 --service sb12-worker --desired-count 0`. Then re-plan with `worker_desired_count=0` so the state matches.
- **Previous image:** re-plan with the previous `worker_image`, or run `aws ecs update-service --cluster sb12 --service sb12-worker --task-definition sb12-worker:<n>` and then re-plan.

## 7. Vercel media access (OIDC) (BORD-1109)

`foundation/vercel_media_access.tf` gives switchbord-app and switchbord-api (Production only) the media bucket without
static AWS keys. Each function invocation carries a Vercel OIDC token, and `@repo/storage` exchanges it for a short-lived
role session (`sts:AssumeRoleWithWebIdentity`). IAM only: global, free, nothing regional.

| Resource | Settings |
|---|---|
| OIDC provider | URL `https://oidc.vercel.com/switchbord` (Vercel team issuer), client id (audience) `https://vercel.com/switchbord`, tag `sb12-vercel-oidc`. No thumbprint: IAM checks the issuer's certificate against its trusted CAs. |
| Role `sb12-vercel-media` | Trust: `sts:AssumeRoleWithWebIdentity` from that provider only, with `StringEquals` on `oidc.vercel.com/switchbord:aud` = `https://vercel.com/switchbord` and `oidc.vercel.com/switchbord:sub` = exactly `owner:switchbord:project:switchbord-app:environment:production` or `owner:switchbord:project:switchbord-api:environment:production`. Preview and development deployments, other projects and other teams are refused. `max_session_duration` = `vercel_media_role_max_session_seconds` (default 7200). |
| Inline policy `sb12-vercel-media` | `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `arn:aws:s3:::sb12-media-311011099108-eu-south-1/*`. No KMS: the bucket is SSE-S3. |
| Outputs | `vercel_media_role_arn`, `vercel_oidc_provider_arn` (null when disabled) |

- **No `s3:ListBucket`.** App and api never list (`listFiles` has no caller there), and no code tells a missing key
  (404) from 403; both reach the same error path. Without it a missing key answers 403, so the role cannot probe which
  keys exist. If app or api ever list, add a prefix-scoped `s3:ListBucket` in a reviewed PR. The worker keeps List on
  its own task role.
- **Vercel facts** (REST API, read-only, 2026-11-17): team slug `switchbord`. Both projects have
  `oidcTokenConfig = {enabled: true, issuerMode: "team"}`. Vercel documents the token as
  `iss = https://oidc.vercel.com/<team slug>` (team mode), `aud = https://vercel.com/<team slug>` and
  `sub = owner:<team slug>:project:<project name>:environment:<environment>`.
- **Renames.** Renaming the team or a project changes `sub` (and the team slug changes `iss`/`aud`). Add the new
  values in `vercel_media_access.tf` and in `ALLOWED_OIDC_PROVIDERS` (`scripts/review_plan.py`), apply, then rename.
  Keep the issuer mode on **Team**: Global changes `iss` to `https://oidc.vercel.com`, which this provider does not match.
- **Plan gate.** `review_plan.py` reads the trust policy at plan time (it is built from locals, not from the provider's
  `arn`). It fails an issuer or audience outside `ALLOWED_OIDC_PROVIDERS`, any operator other than `StringEquals` on
  `aud`/`sub` (`StringLike`, `...IfExists`, `ForAnyValue:...`), and any `*` or `?` in their values.

### Session length and presigned URLs

- A presigned URL stops working when the session that signed it expires, whatever its `X-Amz-Expires` says.
- `@repo/storage` requests `STORAGE_AWS_ROLE_SESSION_SECONDS` (default 7200). It signs only with a session that still
  has the longest presign TTL plus 300 s left, and refreshes before that. The longest TTL is the maximum of
  `STORAGE_PROVIDER_URL_TTL_SECONDS` (default 3600), `STORAGE_MEDIA_URL_TTL_SECONDS` (default 600) and the code's own
  defaults (`getSignedUrl` 3600 s, presigned PUT 300 s). With the defaults that is one STS call per warm function
  instance about every 50 minutes, shared by both S3 clients (objects and presigned PUT).
- On the OIDC path a call that asks for a longer TTL than that throws instead of signing a URL that would die with its
  session.
- Rule: longest TTL + 900 ≤ `STORAGE_AWS_ROLE_SESSION_SECONDS` ≤ `vercel_media_role_max_session_seconds`. A shorter
  session makes storage calls throw a configuration error instead of signing URLs that die early. Raising a TTL
  means raising both values.
- Credential precedence in `@repo/storage`: the role ARN (OIDC; only with `STORAGE_DRIVER=aws_s3` and `VERCEL=1`) >
  `STORAGE_ACCESS_KEY` + `STORAGE_SECRET_KEY` > the SDK default chain (the ECS task role on the worker, unchanged).
  Outside Vercel the role ARN is ignored. STS is called in `STORAGE_REGION` (eu-south-1), not in the function region
  that Vercel puts in `AWS_REGION`.

### Env for switchbord-app and switchbord-api (Production scope only; set at the flip)

| Name | Value |
|---|---|
| `STORAGE_DRIVER` | `aws_s3` |
| `STORAGE_REGION` | `eu-south-1` |
| `STORAGE_BUCKET` | `sb12-media-311011099108-eu-south-1` |
| `STORAGE_AWS_ROLE_ARN` | `terraform -chdir=infra/aws/foundation output -raw vercel_media_role_arn` |
| `STORAGE_AWS_ROLE_SESSION_SECONDS` | leave unset (7200) unless the TTLs change |

- Remove `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_ENDPOINT` and `STORAGE_PUBLIC_URL` (the MinIO values,
  set on app today; api has no `STORAGE_*` variable at all). The role wins over static keys anyway, but stale keys
  must not linger. This replaces the "IAM user keys" row of the PR #1605 env table: no IAM user is created or needed.
- Never scope `STORAGE_AWS_ROLE_ARN` to Preview or Development: the trust refuses those subjects, so every storage call
  there would fail.
- `STORAGE_PRIVATE_MEDIA` and `STORAGE_LEGACY_PUBLIC_URLS` follow the PR #1605 switch sequence. The role does not
  change that sequence.

### Enable

1. **Vercel OIDC toggle.** Already on for both projects (issuer mode Team). Check under Project Settings → Security →
   Secure backend access with OIDC federation, or in the project API's `oidcTokenConfig`.
2. **Apply** (controller). Plan as in section 3, with `worker.auto.tfvars` in place. Review with
   `review_plan.py … --allow-noop`: exactly 3 creates (the provider, the role and its inline policy), every other
   resource a no-op. Apply that plan.
3. **Read back.** `aws iam get-role --role-name sb12-vercel-media` (trust as above, `MaxSessionDuration` 7200),
   `aws iam get-role-policy --role-name sb12-vercel-media --policy-name sb12-vercel-media`,
   `aws iam list-open-id-connect-providers`. Optional: `aws iam simulate-principal-policy` with the role ARN gives
   `allowed` for `s3:GetObject` on `<media bucket>/x` and `implicitDeny` for `s3:ListBucket`.
4. **Env.** Set the table above on both projects, Production only, in the PR #1605 switch rollout.
5. **Rebuild.** Redeploy both projects. Env changes reach new deployments only, and `next.config` reads the
   `STORAGE_*` values at build time (CSP `frame-src`).
6. **Verify.** Open a media message (the `/api/media` 302, then 200 from S3), upload an attachment, and look for
   `AssumeRoleWithWebIdentity` on `sb12-vercel-media` in CloudTrail.

### Roll back

- **Env (fast).** Remove `STORAGE_AWS_ROLE_ARN` on app and api, restore the previous `STORAGE_*` values, redeploy.
  Without the role ARN the code is exactly the pre-BORD-1109-OIDC path (static keys, else the default chain).
- **Infrastructure.** In a PR, set `vercel_media_access_enabled = false` (the committed default, never a `-var`). Plan,
  review with `review_plan.py … --allow-noop --allow-vercel-media-delete` (only the provider, the role and its policy
  may be deleted), apply. Sessions already issued stay valid until they expire (at most 2 h). To cut them at once,
  use "Revoke active sessions" on the role first; it adds an inline deny outside Terraform, so delete the role or
  re-plan afterwards.
- **Code.** Inert without `STORAGE_AWS_ROLE_ARN`; reverting the PR is safe.

## Not in this root (follow-ups)

- **Production account, budget alerts, CloudTrail/GuardDuty, quota raises, IAM Identity Center.** These are BORD-1106 scope, but they are owner-gated and outside this lab boundary: budgets and account settings must not be modified here.
- **CI plan from GitHub Actions.** Needs an OIDC role, which this slice may not create.
- **KMS customer-managed keys.** The buckets use SSE-S3 on purpose. A4's SSE-KMS and CloudFront OAC come later.
- **Later slices.** ALB, CloudFront and the app/api services (A3); Aurora roles and schema (A2).
