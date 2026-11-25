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
