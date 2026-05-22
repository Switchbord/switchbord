export const appConnectSrcDirective =
	"connect-src 'self' https://*.supabase.co wss://*.supabase.co wss://jazlpcbhkjtsbxeevesq.supabase.co https://api.linear.app https://api.anthropic.com https://api.openai.com https://us.i.posthog.com https://us.posthog.com https://eu.i.posthog.com https://eu.posthog.com https://eu-assets.i.posthog.com https://fpnpmcdn.net https://fpjscdn.net https://*.fpjs.io https://*.ingest.sentry.io https://*.ingest.de.sentry.io";

export const buildAppContentSecurityPolicy = (
	frameSrcDirective: string,
): string =>
	[
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline' 'unsafe-eval' https://eu-assets.i.posthog.com https://fpnpmcdn.net https://fpjscdn.net https://browser.sentry-cdn.com https://js.sentry-cdn.com https://connect.facebook.net",
		"script-src-elem 'self' 'unsafe-inline' https://eu-assets.i.posthog.com https://fpnpmcdn.net https://fpjscdn.net https://browser.sentry-cdn.com https://js.sentry-cdn.com https://connect.facebook.net",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob: https:",
		"media-src 'self' blob: https:",
		"font-src 'self' data:",
		appConnectSrcDirective,
		"worker-src 'self' blob:",
		frameSrcDirective,
		"frame-ancestors 'none'",
	].join("; ");
