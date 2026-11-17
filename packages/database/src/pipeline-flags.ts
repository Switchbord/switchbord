/**
 * BORD-1093: env flags for the M1 pipeline-hardening changes.
 *
 * Every flag defaults to OFF, i.e. today's behaviour. Production turns a fix on
 * by setting the variable to "true" (or "1" / "on" / "yes") on the worker, and
 * turns it off again the same way — no redeploy of code needed.
 *
 *   MESSAGE_STATUS_CAS        guarded compare-and-set status write (MSG-13)
 *   META_SEND_GUARD           `submitting` claim + ambiguous → unknown, no blind
 *                             re-POST (MSG-17); also enables the Meta send
 *                             deadline (META_SEND_TIMEOUT_MS, default 15 s) —
 *                             without the guard the POST keeps no deadline
 *   WEBHOOK_EARLY_BROADCAST   publish the inbox broadcast right after the
 *                             inbound message commit (MSG-08 / FE-18)
 *   WEBHOOK_EFFECT_LEDGER     per-message side-effect ledger so a retry re-runs
 *                             only the effects that did not complete (MSG-06)
 *
 * Always on (pure fixes, covered by tests): the provider_message_id double-send
 * guard, the error-class table and the per-stage webhook timing log
 * (WEBHOOK_STAGE_TIMING_LOG=off|all).
 */

const TRUE_VALUES = new Set(["1", "true", "on", "yes"]);

export const readBooleanFlag = (
	name: string,
	env: Record<string, string | undefined> = process.env,
): boolean => TRUE_VALUES.has((env[name] ?? "").trim().toLowerCase());

export const isMessageStatusCasEnabled = (
	env: Record<string, string | undefined> = process.env,
) => readBooleanFlag("MESSAGE_STATUS_CAS", env);

export const isMetaSendGuardEnabled = (
	env: Record<string, string | undefined> = process.env,
) => readBooleanFlag("META_SEND_GUARD", env);

export const isWebhookEarlyBroadcastEnabled = (
	env: Record<string, string | undefined> = process.env,
) => readBooleanFlag("WEBHOOK_EARLY_BROADCAST", env);

export const isWebhookEffectLedgerEnabled = (
	env: Record<string, string | undefined> = process.env,
) => readBooleanFlag("WEBHOOK_EFFECT_LEDGER", env);

export type WebhookStageTimingLogMode = "off" | "all" | "default";

/**
 * `default` logs envelopes that carried inbound messages, failed, or took
 * ≥ 1 s; `all` logs every envelope; `off` disables the log line.
 */
export const resolveWebhookStageTimingLogMode = (
	env: Record<string, string | undefined> = process.env,
): WebhookStageTimingLogMode => {
	const raw = (env.WEBHOOK_STAGE_TIMING_LOG ?? "").trim().toLowerCase();
	if (raw === "off" || raw === "false" || raw === "0") return "off";
	if (raw === "all" || raw === "true" || raw === "1") return "all";
	return "default";
};
