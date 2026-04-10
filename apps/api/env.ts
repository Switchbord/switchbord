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
		WHATSAPP_PLATFORM_DATA_MODE: z
			.enum(["mock", "supabase"])
			.optional()
			.default("mock"),
		INTERNAL_API_KEY: z.string().optional(),
	},
	client: {
		NEXT_PUBLIC_APP_URL: z.string().url().optional(),
		NEXT_PUBLIC_WEB_URL: z.string().url().optional(),
		NEXT_PUBLIC_API_URL: z.string().url().optional(),
		NEXT_PUBLIC_DOCS_URL: z.string().url().optional(),
	},
	runtimeEnv: {
		NEXT_PUBLIC_APP_URL:
			process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
		NEXT_PUBLIC_WEB_URL:
			process.env.NEXT_PUBLIC_WEB_URL ?? "http://localhost:3001",
		NEXT_PUBLIC_API_URL:
			process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002",
		NEXT_PUBLIC_DOCS_URL:
			process.env.NEXT_PUBLIC_DOCS_URL ?? "http://localhost:3004",
		WEBHOOK_SIGNATURE_SECRET: process.env.WEBHOOK_SIGNATURE_SECRET,
		META_WEBHOOK_VERIFY_TOKEN: process.env.META_WEBHOOK_VERIFY_TOKEN,
		WHATSAPP_META_ACCESS_TOKEN: process.env.WHATSAPP_META_ACCESS_TOKEN,
		WHATSAPP_PLATFORM_DATA_MODE: process.env.WHATSAPP_PLATFORM_DATA_MODE,
		INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
	},
});
