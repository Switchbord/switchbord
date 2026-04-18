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
	WORKER_POLL_INTERVAL_MS: z.coerce.number().default(5000),
});

export type ControlPlaneEnv = z.infer<typeof controlPlaneSchema>;
export type WorkerEnv = z.infer<typeof workerSchema>;

export const parseControlPlaneEnv = (rawEnv = process.env): ControlPlaneEnv => {
	return controlPlaneSchema.parse(rawEnv);
};

export const parseWorkerEnv = (rawEnv = process.env): WorkerEnv => {
	return workerSchema.parse(rawEnv);
};
