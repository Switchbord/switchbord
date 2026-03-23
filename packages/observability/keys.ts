export interface ObservabilityKeys extends Record<string, unknown> {
	readonly BETTERSTACK_API_KEY?: string;
	readonly BETTERSTACK_URL?: string;
	readonly SENTRY_ORG?: string;
	readonly SENTRY_PROJECT?: string;
	readonly NEXT_PUBLIC_SENTRY_DSN?: string;
}

export const keys = (): ObservabilityKeys => ({
	BETTERSTACK_API_KEY: process.env.BETTERSTACK_API_KEY,
	BETTERSTACK_URL: process.env.BETTERSTACK_URL,
	SENTRY_ORG: process.env.SENTRY_ORG,
	SENTRY_PROJECT: process.env.SENTRY_PROJECT,
	NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
});
