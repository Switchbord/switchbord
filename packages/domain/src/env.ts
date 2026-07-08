import { z } from "zod";

const commonSchema = z.object({
	NODE_ENV: z
		.enum(["development", "test", "production"])
		.default("development"),
	SUPABASE_URL: z.string().url().optional(),
	SUPABASE_KEY: z.string().optional(),
});

const controlPlaneSchema = commonSchema.extend({
	CONTROL_PLANE_PORT: z.coerce.number().default(4000),
	WEBHOOK_SIGNATURE_SECRET: z
		.string()
		.min(16, "Webhook signature secret is required"),
	SELF_HOSTED: z
		.enum(["true", "false"])
		.default("false")
		.transform((v) => v === "true"),
	FEATURE_FLAGS: z.string().default(""),
});

const workerSchema = commonSchema.extend({
	// Reduced from 5000 to 1000 ms — serves as a fast fallback for cases where
	// the Realtime postgres_changes listener misses an INSERT (reconnects, etc.).
	// The primary trigger is now event-driven (see startRealtimeJobListener in
	// apps/worker/src/index.ts), so the polling overhead is minimal.
	WORKER_POLL_INTERVAL_MS: z.coerce.number().default(1000),
	// Observability-only: sample backlog metadata at a low cadence so production
	// logs can distinguish queue starvation from slow job execution without
	// adding per-cycle database pressure.
	WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: z.coerce
		.number()
		.min(1)
		.default(60_000),
	// In-process dispatch concurrency. Each loop runs an independent
	// claim/execute/poll cycle. The DB-side claim_next_outbox_job uses
	// SELECT FOR UPDATE SKIP LOCKED so concurrent loops are race-safe.
	//
	// Default 1 preserves the historical sequential behaviour. Production
	// values of 4-8 cut campaign-burst drain time roughly proportionally;
	// the upper bound is constrained by Supabase pool capacity (each
	// concurrent loop holds 1-2 connections during job execution) and Meta
	// per-channel send rate limits.
	WORKER_DISPATCH_CONCURRENCY: z.coerce
		.number()
		.int()
		.min(1)
		.max(64)
		.default(1),

	// Fast-lane reservation. The first N dispatch loops claim FAST jobs only
	// (skipping slow 30-60s LLM draft jobs: connector.draft_run /
	// connector.proactive_draft / agent.run / campaign.responder.draft), so the
	// inbound-webhook-persistence and outbound-message-dispatch fast path always
	// has worker capacity even when a campaign floods the queue with proactive
	// drafts. Clamped at runtime to < WORKER_DISPATCH_CONCURRENCY so at least one
	// loop can still drain slow jobs. Default 0 preserves prior behaviour (every
	// loop claims anything). Recommended for a draft-heavy campaign: ~25-30% of
	// concurrency (e.g. 8 of 30).
	WORKER_FAST_LANE_RESERVED: z.coerce.number().int().min(0).max(64).default(0),

	// Slow-lane reservation — the symmetric guarantee to the fast lane. The LAST
	// N dispatch loops claim ONLY the slow LLM job types
	// (connector.draft_run / connector.proactive_draft / agent.run /
	// campaign.responder.draft / audio.transcribe), so GB-Agent draft generation
	// always has worker capacity even when a large lower-priority backlog
	// continuously refills the queue. Without this, the strict
	// (priority ASC, scheduled_at ASC) picker can starve a higher-numbered
	// priority tier indefinitely: 2026-07-08 prod incident — a Meta-rate-limited
	// campaign kept ~1.6k message.dispatch jobs (priority 30) perpetually
	// eligible, so priority-55 proactive drafts sat unclaimed for 6 hours and
	// auto-response was fully dead. Clamped at runtime so
	// fast + slow reservations always leave >= 1 unrestricted loop.
	// Default 0 preserves prior behaviour. Recommended: 2-4 of 30.
	WORKER_SLOW_LANE_RESERVED: z.coerce.number().int().min(0).max(64).default(0),
});

export type ControlPlaneEnv = z.infer<typeof controlPlaneSchema>;
export type WorkerEnv = z.infer<typeof workerSchema>;

export const parseControlPlaneEnv = (rawEnv = process.env): ControlPlaneEnv => {
	return controlPlaneSchema.parse(rawEnv);
};

export const parseWorkerEnv = (rawEnv = process.env): WorkerEnv => {
	return workerSchema.parse(rawEnv);
};
