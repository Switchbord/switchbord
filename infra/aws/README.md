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
  - Deletes never pass, except the restore host's with `--allow-restore-host-delete`.
  - Re-creating the host needs `--allow-restore-host-create`.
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

## Not in this root (follow-ups)

- **Production account, budget alerts, CloudTrail/GuardDuty, quota raises, IAM Identity Center.** These are BORD-1106 scope, but they are owner-gated and outside this lab boundary: budgets and account settings must not be modified here.
- **CI plan from GitHub Actions.** Needs an OIDC role, which this slice may not create.
- **KMS customer-managed keys.** The buckets use SSE-S3 on purpose. A4's SSE-KMS and CloudFront OAC come later.
- **Later slices.** ALB, CloudFront and ECS services (A3); Aurora roles and schema (A2).
