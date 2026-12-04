# Cognito R1 plan review (BORD-1138)

**Plan only. No apply, state write, deployment, or rehearsal approval.**

## Why target Cognito

Offline replay at foundation tree `2fd1f93fdbd70244003b1a31021aca778801597e`:

| Saved evidence | Existing create gate |
| --- | --- |
| Ten Cognito targets | Rejects incomplete plan and missing `cognito` output |
| Same targets plus count-zero SES identity | Rejects incomplete plan only; `cognito` is present |
| Untargeted foundation with ingress ZIP off | Rejects 69 outside creates (including 27 Milan bridge resources) and 16 extra output creates |
| Simulated Cognito-last residual | Rejects the two extra output creates `outbox_doorbell_queue_url_template` and `postgrest_internal_url` |
| Same simulation with those outputs already reconciled | Passes; not a real plan or a reconciliation procedure |

Both unexpected outputs are local-only and absent in the earlier targeted plans.
A complete-plan output exception or separate reconciliation would not remove the
held Milan bridge's resource creates. Do not apply the bridge to make Cognito pass.
A targeted create review is the narrower path: the ten resource targets plus
`aws_sesv2_email_identity.cognito` at count zero. The eleventh target is needed
for the `cognito` output's DKIM-token expression; it must not create SES.

## Gate and offline replay

Use `review_cognito_plan.py --mode targeted-create` with the **local saved
binary**, not a JSON sidecar. Terraform's JSON does not expose the target list.
This mode checks the exact 11 stored targets and the embedded foundation HCL
and provider lock against the reviewed checkout, then decodes the same binary
with local `terraform show -json`. It requires a clean shared-gate PASS and all
existing Cognito create checks, plus strictly bounded actions, outputs, flags,
in-scope checks, and the actual ZIP path and digest. It rejects moves, imports,
deposed instances, replacements, drift, deferred resources, failed checks, and
any additional resource or output change, even an outside no-op. The two
expected IAM policy-document reads are not deferred resources.

To replay privately, use a disposable checkout and the Terraform and provider
versions from `foundation/versions.tf` and `.terraform.lock.hcl`. Install only
from a trusted local provider mirror (`terraform init -backend=false -get=false
-lockfile=readonly -plugin-dir="$LOCAL_PROVIDER_MIRROR"`); no backend or state
access is needed. Place the reviewed ZIP at the default build path. From
`infra/aws/foundation`:

```sh
umask 077
# PLAN: absolute path to the private saved binary. ZIP_SHA256: reviewed build's hex pin.
python3 -B ../scripts/review_cognito_plan.py "$PLAN" --mode targeted-create \
  --expect-zip-sha256 "$ZIP_SHA256" --zip ../../../apps/cognito-triggers/dist/cognito-triggers.zip
```

The archived eleven-target binary and independent redo pass this check; the
ten-target binary fails. Their default production URLs and `COGNITO_DEFAULT`
mail are historical planning evidence only. Keep raw artifacts private (0700
directory, 0600 files), off logs, and out of Git. Do not use an archived binary
for an apply. This gate emits only fixed diagnostics and a minimal PASS summary
with the plan/ZIP digests; it never emits the decoded JSON. `--summary-out`, if
used, must name a new file. Legacy `create`/`noop` still use JSON and do not
accept the incomplete plan. There is no targeted noop, resume, update or delete
mode.

## Future controller-only plan recipe (not run by this PR)

After owner decisions, use a clean detached tree at the reviewed revision in
the approved foundation account, region and workspace. Verify the effective
worker pins, current caller, existing OIDC provider and resource-name collisions
separately. Pin the foundation, gate, provider lock and trigger source revisions;
build `cognito-triggers` at the reviewed revision and require its digest to
match the checked-in pin. Do not override the pin/path, use foreign tfvars,
inject CLI flags via `TF_CLI_ARGS*`, skip refresh, add `-replace`, or turn on
other slices to satisfy this gate. Install only approved private tfvars and
keep `cognito_ses_identity_domain` empty. After controller authorization and
backend initialization, from `infra/aws/foundation`:

```sh
umask 077
# PLAN is a new file in a private evidence directory. Do not run in this PR.
terraform plan -input=false -lock=false -out="$PLAN" \
  -target=aws_cloudwatch_log_group.cognito_triggers \
  -target=aws_cognito_user_pool.users \
  -target=aws_cognito_user_pool_client.app \
  -target=aws_iam_role.cognito_triggers \
  -target=aws_iam_role.vercel_cognito_admin \
  -target=aws_iam_role_policy.cognito_triggers \
  -target=aws_iam_role_policy.vercel_cognito_admin \
  -target=aws_lambda_function.cognito_triggers \
  -target=aws_lambda_permission.cognito_triggers \
  -target=aws_secretsmanager_secret.cognito_identity \
  -target=aws_sesv2_email_identity.cognito
```

Run the binary review above, adding `--allow-developer-email` **only** for
the approved SES inputs. Require exactly ten creates, the two unchanged
dependencies (boundary guard and Vercel OIDC provider), two IAM reads, a
`cognito` create and the unchanged OIDC ARN output. Review the effective origin,
endpoint and email inputs against owner approval off-log. Have a second operator
review the fresh plan and compare its resource values/unknowns to the reviewed
shape, explaining only explicitly approved input differences. Preserve the
same binary/ZIP digests through handoff. `-lock=false` is for planning only;
neither it nor a gate PASS certifies live freshness or approves a state write.
Targeted review does not check the rest of the foundation.

If separately authorized provisioning ever happens, read back the computed
IDs/ARNs, exact IAM policies and Production-only trust, scoped Lambda invoke
grant, deployed `CodeSha256`, chosen mail settings, and the absence of an
unexpected secret version or SES resource. Do not return the client secret in
readback. Independently review an untargeted residual: Cognito should be no-op
with `cognito` already present while held slices and unrelated outputs remain
unapproved. Do not use a whole-root no-op verdict as a prerequisite when other
slices are still pending, and never approve residual mutations by bypassing a
gate.

## Owner blockers and rollback

- **Client-secret custody first:** the current ten-create path includes a
  confidential app client. Keeping it here persists its secret in versioned
  foundation state and subsequent plans. Separate-root or out-of-band custody
  needs a separately reviewed configuration/gate and fresh evidence.
- **Preview:** approve a stable HTTPS origin, matching
  `/api/internal/cognito/identity` endpoint and app/link callback configuration.
  Decide Deployment Protection access; separately approve preview app inputs,
  matching HMAC custody and Aurora identity RPC readiness. Keep production dark
  and preview admin features off unless separately reviewed; trust stays
  Production-only.
- **Mail:** branded sign-up/reset links need `DEVELOPER`, a verified same-account
  Milan SES identity and matching From, sandbox recipients if applicable, and
  separate authorization for the Cognito email service-linked role. Approve any
  mailbox/DNS verification or delegation first. `COGNITO_DEFAULT` proves no
  branded-link rehearsal; a narrower migrated-sign-in-only scope requires an
  explicit owner decision.

Revert this PR to remove the review path; no cloud rollback is exercised or
authorized. No HCL, flags, trust, app config, SES, credentials, or state changes
are part of this PR.
