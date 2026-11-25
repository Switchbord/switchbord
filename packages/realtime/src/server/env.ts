/**
 * Server env for the AppSync publish path (BORD-1111, impl/adr/rt.md §6).
 *
 * Defaults are today's behaviour: with REALTIME_BACKEND unset the backend is
 * `supabase` and nothing below is used. Callers on the hot path check the
 * backend first (`resolveRealtimeBackend`) and read the rest only when it is
 * `appsync` or `both`. Errors name the variable and the expected shape; they
 * never echo a value.
 */
import { type RealtimeBackend, resolveRealtimeBackend } from "../v2/contract";

export type RealtimeEnvSource = Readonly<Record<string, string | undefined>>;

export type RealtimeServerEnv = {
	readonly backend: RealtimeBackend;
	/** `<id>.appsync-api.<region>.amazonaws.com`, or null when unset. */
	readonly httpDomain: string | null;
	/** STS + SigV4 region. */
	readonly region: string;
	/** `sb12-vercel-realtime`; used only when `onVercel`. */
	readonly roleArn: string | null;
	/** Per publish request. */
	readonly publishTimeoutMs: number;
	/** Vercel sets VERCEL=1. */
	readonly onVercel: boolean;
};

export const REALTIME_DEFAULT_REGION = "eu-south-1";
export const REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS = 2000;
export const REALTIME_MIN_PUBLISH_TIMEOUT_MS = 100;
export const REALTIME_MAX_PUBLISH_TIMEOUT_MS = 10_000;

export class RealtimeConfigError extends Error {
	override readonly name = "RealtimeConfigError";
}

const REGION_PATTERN = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;
/** AppSync Events HTTP endpoint (fact sheet §1, §3); custom domains are not accepted. */
const HTTP_DOMAIN_PATTERN =
	/^[a-z0-9]{1,64}\.appsync-api\.([a-z]{2}(?:-[a-z]+)+-\d{1,2})\.amazonaws\.com$/;

export const isAppSyncHttpDomain = (value: string): boolean =>
	HTTP_DOMAIN_PATTERN.test(value);

const readRegion = (raw: string | undefined): string => {
	const value = raw?.trim().toLowerCase() ?? "";
	if (!value) return REALTIME_DEFAULT_REGION;
	if (!REGION_PATTERN.test(value)) {
		throw new RealtimeConfigError(
			"REALTIME_AWS_REGION must be an AWS region name such as eu-south-1.",
		);
	}
	return value;
};

const readHttpDomain = (
	raw: string | undefined,
	region: string,
): string | null => {
	const value = raw?.trim().toLowerCase() ?? "";
	if (!value) return null;
	const match = HTTP_DOMAIN_PATTERN.exec(value);
	if (!match) {
		throw new RealtimeConfigError(
			"REALTIME_APPSYNC_HTTP_DOMAIN must be the AppSync Events HTTP host <id>.appsync-api.<region>.amazonaws.com (no scheme, no path).",
		);
	}
	if (match[1] !== region) {
		throw new RealtimeConfigError(
			`REALTIME_APPSYNC_HTTP_DOMAIN is in ${match[1]} but REALTIME_AWS_REGION is ${region}; SigV4 must use the API's region.`,
		);
	}
	return value;
};

const readPublishTimeoutMs = (raw: string | undefined): number => {
	const value = raw?.trim() ?? "";
	if (!value) return REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS;
	if (!/^\d{1,9}$/.test(value)) {
		throw new RealtimeConfigError(
			"REALTIME_PUBLISH_TIMEOUT_MS must be a whole number of milliseconds.",
		);
	}
	return Math.min(
		REALTIME_MAX_PUBLISH_TIMEOUT_MS,
		Math.max(REALTIME_MIN_PUBLISH_TIMEOUT_MS, Number.parseInt(value, 10)),
	);
};

export const readRealtimeServerEnv = (
	env: RealtimeEnvSource = process.env,
): RealtimeServerEnv => {
	const region = readRegion(env.REALTIME_AWS_REGION);
	return {
		backend: resolveRealtimeBackend(env.REALTIME_BACKEND),
		httpDomain: readHttpDomain(env.REALTIME_APPSYNC_HTTP_DOMAIN, region),
		region,
		roleArn: env.REALTIME_AWS_ROLE_ARN?.trim() || null,
		publishTimeoutMs: readPublishTimeoutMs(env.REALTIME_PUBLISH_TIMEOUT_MS),
		onVercel: env.VERCEL === "1",
	};
};
