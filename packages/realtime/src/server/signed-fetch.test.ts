import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	AwsRequestTimeoutError,
	type FetchLike,
	type SignedAwsFetchInit,
	signedAwsFetch,
} from "./signed-fetch";
import { CURRENT_CHANNEL, HTTP_DOMAIN, WS_A } from "./test-fakes";

// Fixed, dummy, non-functional identity (not shaped like a real AWS key id).
const IDENTITY = {
	accessKeyId: "test-id-0001",
	secretAccessKey: "test-value-0001",
	sessionToken: "test-session-0001",
};
const FIXED_NOW = Date.UTC(2026, 10, 18, 12, 30, 45);
const URL_EVENT = `https://${HTTP_DOMAIN}/event`;
const BODY = JSON.stringify({
	channel: `/ws/${WS_A}/${CURRENT_CHANNEL}`,
	events: ['{"v":2,"kind":"signal"}'],
});

const sha256Hex = (value: string) =>
	createHash("sha256").update(value, "utf8").digest("hex");
const hmac = (secret: string | Buffer, value: string) =>
	createHmac("sha256", secret).update(value, "utf8").digest();

/** Independent SigV4 (AWS docs, "Create a signed AWS API request"). */
const expectedAuthorization = (
	signedHeaders: Record<string, string>,
	body: string,
	longDate: string,
) => {
	const names = Object.keys(signedHeaders).sort();
	const canonicalHeaders = names
		.map((name) => `${name}:${signedHeaders[name].trim()}\n`)
		.join("");
	const canonicalRequest = [
		"POST",
		"/event",
		"",
		canonicalHeaders,
		names.join(";"),
		sha256Hex(body),
	].join("\n");
	const shortDate = longDate.slice(0, 8);
	const scope = `${shortDate}/eu-south-1/appsync/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		longDate,
		scope,
		sha256Hex(canonicalRequest),
	].join("\n");
	let signingKey = hmac(`AWS4${IDENTITY.secretAccessKey}`, shortDate);
	for (const part of ["eu-south-1", "appsync", "aws4_request"]) {
		signingKey = hmac(signingKey, part);
	}
	const signature = createHmac("sha256", signingKey)
		.update(stringToSign, "utf8")
		.digest("hex");
	return `AWS4-HMAC-SHA256 Credential=${IDENTITY.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
};

type Captured = { url: string; init: Parameters<FetchLike>[1] };

const capturingFetch = (status = 200, text = '{"ok":true}') => {
	const calls: Captured[] = [];
	const fetch: FetchLike = async (url, init) => {
		calls.push({ url, init });
		return { status, text: async () => text };
	};
	return { calls, fetch };
};

const baseInit = (
	fetch: FetchLike,
	overrides: Partial<SignedAwsFetchInit> = {},
): SignedAwsFetchInit => ({
	url: URL_EVENT,
	method: "POST",
	body: BODY,
	headers: { accept: "application/json", "content-type": "application/json" },
	service: "appsync",
	region: "eu-south-1",
	credentials: IDENTITY,
	timeoutMs: 1000,
	fetch,
	now: () => FIXED_NOW,
	...overrides,
});

describe("signedAwsFetch (SigV4, service appsync)", () => {
	it("signs deterministically with a fixed clock and fixed credentials, matching an independent SigV4", async () => {
		const { calls, fetch } = capturingFetch();
		const response = await signedAwsFetch(baseInit(fetch));
		expect(response).toEqual({ status: 200, ok: true, body: '{"ok":true}' });
		expect(calls).toHaveLength(1);
		const { url, init } = calls[0];
		expect(url).toBe(URL_EVENT);
		expect(init.method).toBe("POST");
		expect(init.body).toBe(BODY);
		const sent = init.headers;
		expect(sent["x-amz-date"]).toBe("20261118T123045Z");
		expect(sent["x-amz-security-token"]).toBe("test-session-0001");
		expect(sent["x-amz-content-sha256"]).toBe(sha256Hex(BODY));
		const { authorization, ...unsigned } = sent;
		expect(Object.keys(unsigned).sort()).toEqual([
			"accept",
			"content-type",
			"x-amz-content-sha256",
			"x-amz-date",
			"x-amz-security-token",
		]);
		// The HTTP client sets Host from the URL; the signature covers it.
		expect(authorization).toBe(
			expectedAuthorization(
				{ ...unsigned, host: HTTP_DOMAIN },
				BODY,
				"20261118T123045Z",
			),
		);
		expect(authorization).toMatch(
			/^AWS4-HMAC-SHA256 Credential=test-id-0001\/20261118\/eu-south-1\/appsync\/aws4_request, SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
		);

		await signedAwsFetch(baseInit(fetch));
		expect(calls[1].init.headers).toEqual(sent);
	});

	it("mutation: a different body (or clock) gives a different signature", async () => {
		const { calls, fetch } = capturingFetch();
		await signedAwsFetch(baseInit(fetch));
		await signedAwsFetch(
			baseInit(fetch, { body: BODY.replace("signal", "changes") }),
		);
		await signedAwsFetch(baseInit(fetch, { now: () => FIXED_NOW + 1000 }));
		const [a, b, c] = calls.map((call) => call.init.headers.authorization);
		expect(b).not.toBe(a);
		expect(c).not.toBe(a);
		expect(calls[1].init.headers["x-amz-content-sha256"]).not.toBe(
			calls[0].init.headers["x-amz-content-sha256"],
		);
		expect(calls[2].init.headers["x-amz-date"]).toBe("20261118T123046Z");
	});

	it("accepts a credential provider and omits the token header without a session token", async () => {
		const { calls, fetch } = capturingFetch(204, "");
		const response = await signedAwsFetch(
			baseInit(fetch, {
				credentials: async () => ({
					accessKeyId: "test-id-0002",
					secretAccessKey: "test-value-0002",
				}),
			}),
		);
		expect(response.ok).toBe(true);
		expect(calls[0].init.headers["x-amz-security-token"]).toBeUndefined();
		expect(calls[0].init.headers.authorization).toContain(
			"Credential=test-id-0002/",
		);
	});

	it("reports non-2xx as ok:false with the status", async () => {
		const { fetch } = capturingFetch(403, '{"errors":[]}');
		const response = await signedAwsFetch(baseInit(fetch));
		expect(response).toMatchObject({ status: 403, ok: false });
	});

	it("aborts after timeoutMs with a TimeoutError", async () => {
		const hanging: FetchLike = (_url, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener("abort", () =>
					reject(new Error("aborted by signal")),
				);
			});
		const started = Date.now();
		const error = await signedAwsFetch(
			baseInit(hanging, { timeoutMs: 20 }),
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(AwsRequestTimeoutError);
		expect((error as Error).name).toBe("TimeoutError");
		expect((error as Error).message).toBe("AWS request timed out after 20 ms");
		expect(Date.now() - started).toBeLessThan(1000);
	});

	it("refuses anything but https", async () => {
		const { calls, fetch } = capturingFetch();
		await expect(
			signedAwsFetch(baseInit(fetch, { url: `http://${HTTP_DOMAIN}/event` })),
		).rejects.toThrow(/https/);
		expect(calls).toHaveLength(0);
	});
});
