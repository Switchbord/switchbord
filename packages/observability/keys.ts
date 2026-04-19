import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export interface ObservabilityKeys extends Record<string, unknown> {
	readonly BETTERSTACK_API_KEY?: string;
	readonly BETTERSTACK_URL?: string;
	readonly BETTER_STACK_HEARTBEAT_URL?: string;
	readonly SENTRY_ORG?: string;
	readonly SENTRY_PROJECT?: string;
	readonly NEXT_PUBLIC_SENTRY_DSN?: string;
	readonly SENTRY_AUTH_TOKEN?: string;
	readonly NEXT_PUBLIC_POSTHOG_KEY?: string;
	readonly NEXT_PUBLIC_POSTHOG_HOST?: string;
}

export const keys = () =>
	createEnv({
		server: {
			BETTERSTACK_API_KEY: z.string().optional(),
			BETTERSTACK_URL: z.string().optional(),
			BETTER_STACK_HEARTBEAT_URL: z.string().optional(),
			SENTRY_ORG: z.string().optional(),
			SENTRY_PROJECT: z.string().optional(),
			SENTRY_AUTH_TOKEN: z.string().optional(),
		},
		client: {
			NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
			NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
			NEXT_PUBLIC_POSTHOG_HOST: z.string().optional(),
		},
		runtimeEnv: {
			BETTERSTACK_API_KEY: process.env.BETTERSTACK_API_KEY,
			BETTERSTACK_URL: process.env.BETTERSTACK_URL,
			BETTER_STACK_HEARTBEAT_URL: process.env.BETTER_STACK_HEARTBEAT_URL,
			SENTRY_ORG: process.env.SENTRY_ORG,
			SENTRY_PROJECT: process.env.SENTRY_PROJECT,
			NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
			SENTRY_AUTH_TOKEN: process.env.SENTRY_AUTH_TOKEN,
			NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
			NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
		},
	});
