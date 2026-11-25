// Test harness: createHandler() with a recording fake fetch, an in-memory
// secret loader and a captured log. No network, no AWS.
import { createHandler } from "../src/handler";
import { createSecretCache } from "../src/secret";

export const GOLDEN_SECRET = "fake-identity-hmac-secret-0123456789abcdef";
export const GOLDEN_TIMESTAMP_MS = 1_700_000_000_000;
export const IDENTITY_ENDPOINT =
	"https://app.example.test/api/internal/cognito/identity";
export const SECRET_ARN =
	"arn:aws:secretsmanager:eu-south-1:000000000000:secret:sb12/cognito/identity-AbCdEf";
export const SITE_URL = "https://app.example.test";

export interface RecordedCall {
	url: string;
	method: string | undefined;
	redirect: string | undefined;
	headers: Record<string, string>;
	body: string;
	json: Record<string, unknown>;
	signal: AbortSignal | undefined;
}

export const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

export const createHarness = (
	options: {
		reply?: (call: RecordedCall) => Response | Promise<Response>;
		secretJson?: string;
		loadSecret?: () => Promise<string>;
		env?: Record<string, string | undefined>;
	} = {},
) => {
	const calls: RecordedCall[] = [];
	const logs: string[] = [];
	const secretLoads: string[] = [];
	const fakeFetch = async (input: unknown, init?: RequestInit) => {
		const body = String(init?.body ?? "");
		const call: RecordedCall = {
			url: String(input),
			method: init?.method,
			redirect: init?.redirect,
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
			body,
			json: JSON.parse(body) as Record<string, unknown>,
			signal: init?.signal ?? undefined,
		};
		calls.push(call);
		return options.reply ? options.reply(call) : jsonResponse({ ok: false });
	};
	const handler = createHandler({
		env: {
			SB_IDENTITY_ENDPOINT: IDENTITY_ENDPOINT,
			SB_IDENTITY_SECRET_ARN: SECRET_ARN,
			SITE_URL,
			...options.env,
		},
		fetch: fakeFetch as typeof fetch,
		now: () => GOLDEN_TIMESTAMP_MS,
		secrets: createSecretCache(async (arn) => {
			secretLoads.push(arn);
			if (options.loadSecret) return options.loadSecret();
			return (
				options.secretJson ?? JSON.stringify({ hmacSecret: GOLDEN_SECRET })
			);
		}),
		log: (line) => logs.push(line),
	});
	return { handler, calls, logs, secretLoads };
};

/** A fake fetch reply that rejects when its signal aborts and never settles otherwise. */
export const hangUntilAborted = (call: RecordedCall): Promise<Response> =>
	new Promise((_, reject) => {
		call.signal?.addEventListener("abort", () => reject(new Error("aborted")));
	});
