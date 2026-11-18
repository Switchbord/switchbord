/**
 * SigV4-signed HTTPS request (BORD-1111), bounded by a timeout.
 *
 * `@smithy/signature-v4` and `@aws-crypto/sha256-js` are imported on the first
 * signed request, never at module load, so importing `@repo/realtime/server`
 * with REALTIME_BACKEND unset loads no AWS code. `fetch` and the clock are
 * injectable for tests.
 */
import type { Sha256 } from "@aws-crypto/sha256-js";
import type { SignatureV4 } from "@smithy/signature-v4";
import type { AwsCredentialProvider, AwsCredentials } from "./credentials";

export type FetchLike = (
	url: string,
	init: {
		method: string;
		headers: Record<string, string>;
		body?: string;
		signal: AbortSignal;
	},
) => Promise<{ readonly status: number; text(): Promise<string> }>;

export type SignedAwsFetchInit = {
	readonly url: string;
	readonly method?: "GET" | "POST";
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: string;
	/** SigV4 signing name, e.g. `appsync`. */
	readonly service: string;
	readonly region: string;
	readonly credentials: AwsCredentials | AwsCredentialProvider;
	/** Covers the request and reading the response body. */
	readonly timeoutMs: number;
	readonly fetch?: FetchLike;
	/** Signing clock (ms since epoch). */
	readonly now?: () => number;
};

export type SignedAwsResponse = {
	readonly status: number;
	readonly ok: boolean;
	readonly body: string;
};

export class AwsRequestTimeoutError extends Error {
	override readonly name = "TimeoutError";
	constructor(readonly timeoutMs: number) {
		super(`AWS request timed out after ${timeoutMs} ms`);
	}
}

type SignerModules = {
	readonly SignatureV4: typeof SignatureV4;
	readonly Sha256: typeof Sha256;
};

let signerModules: Promise<SignerModules> | undefined;

const loadSignerModules = (): Promise<SignerModules> => {
	signerModules ??= Promise.all([
		import("@smithy/signature-v4"),
		import("@aws-crypto/sha256-js"),
	]).then(
		([signature, sha256]) => ({
			SignatureV4: signature.SignatureV4,
			Sha256: sha256.Sha256,
		}),
		(error: unknown) => {
			signerModules = undefined;
			throw error;
		},
	);
	return signerModules;
};

const globalFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

export const signedAwsFetch = async (
	init: SignedAwsFetchInit,
): Promise<SignedAwsResponse> => {
	const url = new URL(init.url);
	if (url.protocol !== "https:") {
		throw new Error("signedAwsFetch: only https URLs are signed");
	}
	const method = init.method ?? "GET";
	const { SignatureV4: Signer, Sha256: Hash } = await loadSignerModules();
	const signer = new Signer({
		service: init.service,
		region: init.region,
		credentials:
			typeof init.credentials === "function"
				? init.credentials
				: async () => init.credentials as AwsCredentials,
		sha256: Hash,
	});
	const headers: Record<string, string> = { host: url.host };
	for (const [name, value] of Object.entries(init.headers ?? {})) {
		headers[name.toLowerCase()] = value;
	}
	const signed = await signer.sign(
		{
			method,
			protocol: "https:",
			hostname: url.hostname,
			path: url.pathname,
			query: Object.fromEntries(url.searchParams),
			headers,
			body: init.body,
		},
		{ signingDate: new Date((init.now ?? Date.now)()) },
	);
	// The HTTP client derives Host from the URL (the signed value).
	const { host: _host, ...sendHeaders } = signed.headers;
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	// The race bounds the call even if a fetch implementation ignores the signal.
	const deadline = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(new AwsRequestTimeoutError(init.timeoutMs));
			controller.abort();
		}, init.timeoutMs);
	});
	const exchange = async (): Promise<SignedAwsResponse> => {
		const response = await (init.fetch ?? globalFetch)(url.toString(), {
			method,
			headers: sendHeaders,
			body: init.body,
			signal: controller.signal,
		});
		const body = await response.text();
		return {
			status: response.status,
			ok: response.status >= 200 && response.status < 300,
			body,
		};
	};
	try {
		return await Promise.race([exchange(), deadline]);
	} finally {
		clearTimeout(timer);
	}
};

/** Test seam: forget the loaded signer modules. */
export const resetSignedAwsFetchForTests = (): void => {
	signerModules = undefined;
};
