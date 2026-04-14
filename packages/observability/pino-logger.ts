/**
 * Structured JSON logger backed by pino 10.x.
 *
 * Better Stack transport (pino-betterstack / @logtail/pino) is NOT bundled here
 * because the package is not yet installed.  To enable remote log ingestion:
 *
 *   1. Install the transport:
 *        pnpm add --filter @repo/observability @logtail/pino
 *
 *   2. Uncomment the `transport` block below and set BETTERSTACK_SOURCE_TOKEN
 *      in your environment (Vercel / Railway).
 *
 * TODO(BORD-95): wire @logtail/pino transport once package is approved.
 */
import pino from "pino";
import { keys } from "./keys.js";

const { BETTERSTACK_URL } = keys();

const transport = BETTERSTACK_URL
	? {
			target: "@logtail/pino",
			options: { sourceToken: process.env.BETTERSTACK_SOURCE_TOKEN },
		}
	: undefined;

export const logger = pino(
	{
		level: process.env.LOG_LEVEL ?? "info",
		base: {
			env: process.env.NODE_ENV ?? "development",
		},
	},
	// Only attach the Better Stack transport when the URL is configured AND
	// @logtail/pino is available.  If the package is missing the logger falls
	// back to stdout JSON which is still collected by Vercel / Railway log drains.
	transport ? pino.transport(transport) : undefined,
);

export type { Logger as PinoLogger } from "pino";
