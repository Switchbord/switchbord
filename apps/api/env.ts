import { keys as auth } from "@repo/auth/keys";
import { keys as core } from "@repo/next-config/keys";
import { keys as observability } from "@repo/observability/keys";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
	extends: [auth(), core(), observability()],
	server: {
		WEBHOOK_SIGNATURE_SECRET: z.string().optional(),
		META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
		WHATSAPP_META_ACCESS_TOKEN: z.string().optional(),
		// optional for CI/test envs; hard-fail enforced in middleware.ts (BORD-582)
		INTERNAL_API_KEY: z.string().optional(),
		SELF_HOSTED: z.enum(["true", "false"]).default("false"),
		RESEND_WEBHOOK_SECRET: z.string().optional(),
	},
	client: {
		NEXT_PUBLIC_API_URL: z.string().url().optional(),
		NEXT_PUBLIC_DOCS_URL: z.string().url().optional(),
	},
	runtimeEnv: {
		NEXT_PUBLIC_API_URL: (
			process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002"
		).trim(),
		NEXT_PUBLIC_DOCS_URL: (
			process.env.NEXT_PUBLIC_DOCS_URL ?? "http://localhost:3004"
		).trim(),
		WEBHOOK_SIGNATURE_SECRET: process.env.WEBHOOK_SIGNATURE_SECRET?.trim(),
		META_WEBHOOK_VERIFY_TOKEN: process.env.META_WEBHOOK_VERIFY_TOKEN?.trim(),
		WHATSAPP_META_ACCESS_TOKEN: process.env.WHATSAPP_META_ACCESS_TOKEN?.trim(),
		INTERNAL_API_KEY: process.env.INTERNAL_API_KEY?.trim(),
		SELF_HOSTED: process.env.SELF_HOSTED,
		RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET?.trim(),
	},
});
