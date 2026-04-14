/**
 * Pino logger with optional Better Stack (Logtail) transport.
 *
 * Usage:
 *   import { logger } from '@repo/observability/pino-logger';
 *   logger.info({ jobId }, 'outbox job processed');
 *
 * When BETTERSTACK_SOURCE_TOKEN is set, logs are shipped to Better Stack.
 * Without it, logs go to stdout (pass-through for Vercel/Railway capture).
 *
 * TODO: install @logtail/pino to enable the Better Stack transport:
 *   pnpm add @logtail/pino --filter worker
 *   pnpm add @logtail/pino --filter api
 */
import pino from "pino";

const BETTERSTACK_TOKEN = process.env.BETTERSTACK_SOURCE_TOKEN;
const BETTERSTACK_URL =
	process.env.BETTERSTACK_URL ?? "https://in.logs.betterstack.com";

// biome-ignore lint/suspicious/noExplicitAny: transport config is dynamic
const buildTransport = (): any => {
	if (!BETTERSTACK_TOKEN) {
		return undefined;
	}
	try {
		// @logtail/pino must be installed separately — see TODO above
		return pino.transport({
			target: "@logtail/pino",
			options: {
				sourceToken: BETTERSTACK_TOKEN,
				options: { endpoint: BETTERSTACK_URL },
			},
		});
	} catch {
		// @logtail/pino not installed — fall back to stdout
		return undefined;
	}
};

export const logger = pino(
	{
		level: process.env.LOG_LEVEL ?? "info",
		base: { service: process.env.SERVICE_NAME ?? "switchbord" },
	},
	buildTransport(),
);
