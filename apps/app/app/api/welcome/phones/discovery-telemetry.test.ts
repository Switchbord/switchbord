// @vitest-environment node

import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createSecureServer, type ServerHttp2Session } from "node:http2";
import type { AddressInfo, Server } from "node:net";
import { type PerformanceEntry, PerformanceObserver } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import * as Sentry from "@sentry/nextjs";
import { createPatchedFetcher } from "next/dist/server/lib/patch-fetch";
import { expect, it, vi } from "vitest";
import { GET } from "./route";
import { loopbackIdentity, target } from "./signed-graph.fixture";

const credential = {
	accessToken: `fixture-token-${randomUUID()}`,
	appSecret: `fixture-signer-${randomUUID()}`,
};
vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: async () => ({
		workspaceId: "synthetic workspace",
	}),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	resolvePhoneDiscoveryCredentials: async () => credential,
}));
vi.mock("@/lib/meta-phone-registration", () => ({
	autoRegisterChannel: vi.fn(),
}));

vi.mock("node:http2", async (importOriginal) => {
	const { loopbackH2 } = await import("./signed-graph.fixture");
	return loopbackH2(await importOriginal<typeof import("node:http2")>());
});

async function listen(server: Server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it("keeps signed discovery out of global fetch, Next metrics, Sentry and Node timings", async () => {
	const { accessToken, appSecret } = credential;
	const proof = createHmac("sha256", appSecret)
		.update(accessToken)
		.digest("hex");
	const privateText = `fixture-detail-${randomUUID()}`;
	const errorBody = JSON.stringify({
		error: { code: 100, message: `Invalid appsecret_proof. ${privateText}` },
	});
	const controlPath = "/instrumented-control";
	const http = createServer((req, res) => {
		// Preserve the path/query and provider response if signed Fetch regresses:
		// the timing assertion should see the leak, not a DNS/route failure.
		const control = req.url === controlPath;
		res.writeHead(control ? 200 : 400, { "content-type": "application/json" });
		res.end(control ? "{}" : errorBody);
	});
	const identity = loopbackIdentity();
	const h2 = createSecureServer(identity);
	const sessions = new Set<ServerHttp2Session>();
	const signedReceipts: boolean[] = [];
	h2.on("session", (session) => {
		sessions.add(session);
		session.once("close", () => sessions.delete(session));
		session.on("stream", (stream, headers) => {
			const path = new URL(headers[":path"] ?? "/", target.origin);
			signedReceipts.push(
				headers[":method"] === "GET" &&
					path.pathname.endsWith("/123/phone_numbers") &&
					path.searchParams.get("appsecret_proof") === proof &&
					headers.authorization === `Bearer ${accessToken}`,
			);
			stream.respond({ ":status": 400, "content-type": "application/json" });
			stream.end(errorBody);
		});
	});
	const closeFixtures = async () => {
		http.closeAllConnections();
		for (const session of sessions) session.destroy();
		await Promise.all(
			[http, h2]
				.filter((s) => s.listening)
				.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
		);
	};
	const entries: PerformanceEntry[] = [];
	const observer = new PerformanceObserver((list) =>
		entries.push(...list.getEntries()),
	);
	observer.observe({ entryTypes: ["resource", "http", "http2"] });
	try {
		const origin = await listen(http);
		target.origin = (await listen(h2)).replace("http:", "https:");
		target.ca = identity.cert;
		const controlUrl = origin + controlPath;
		const envelopes: unknown[] = [];
		let sawControlSpan = false;
		vi.stubEnv("SENTRY_DSN", "https://test@telemetry.invalid/1");
		vi.stubEnv("SWITCHBORD_DEMO_MODE", undefined);
		vi.stubEnv("NEXT_OTEL_VERBOSE", "1");
		Sentry.init({
			dsn: process.env.SENTRY_DSN,
			includeLocalVariables: true,
			enableLogs: true,
			integrations: [
				Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
			],
			tracesSampleRate: 1,
			transport: () => ({
				send: async (envelope) => {
					envelopes.push(envelope);
					for (const [header, payload] of envelope[1]) {
						if (
							header.type === "transaction" &&
							typeof payload === "object" &&
							"spans" in payload
						) {
							sawControlSpan ||=
								JSON.stringify(payload.spans)?.includes(controlUrl) === true;
						}
					}
					return {};
				},
				flush: async () => true,
			}),
		} satisfies Sentry.NodeOptions);
		const work = {
			shouldTrackFetchMetrics: true,
			fetchMetrics: [] as { url: string }[],
		};
		const native = globalThis.fetch;
		const fetchUrl = (input: Parameters<typeof fetch>[0]) =>
			new URL(input instanceof Request ? input.url : String(input));
		const patched = createPatchedFetcher(
			(input, init) => {
				const url = fetchUrl(input);
				return native(origin + url.pathname + url.search, {
					...init,
					redirect: "error",
				});
			},
			{
				workAsyncStorage: { getStore: () => work },
				workUnitAsyncStorage: { getStore: () => undefined },
			} as unknown as Parameters<typeof createPatchedFetcher>[1],
		);
		const reads: string[] = [];
		vi.stubGlobal(
			"fetch",
			(input: Parameters<typeof fetch>[0], init?: RequestInit) => {
				const headers = new Headers(
					init?.headers ??
						(input instanceof Request ? input.headers : undefined),
				);
				reads.push(JSON.stringify([fetchUrl(input).href, [...headers], init]));
				return patched(input, init);
			},
		);
		await Sentry.startSpan({ name: "telemetry fixture" }, async () => {
			await (await fetch(controlUrl, { cache: "no-store" })).text();
			const res = await GET(
				new Request(
					"http://localhost/api/welcome/phones?wabaId=123&view=identity",
				),
			);
			expect(res.status === 502).toBe(true);
			expect(
				isDeepStrictEqual(await res.json().catch(() => undefined), {
					error: "meta_phone_app_proof",
					diagnostics: { httpStatus: 400, metaCode: 100 },
				}),
			).toBe(true);
		});
		await closeFixtures(); // Include stream/session teardown in the timing window.
		expect(await Sentry.flush()).toBe(true);
		await new Promise<void>((resolve) => setImmediate(resolve));
		entries.push(...observer.takeRecords());
		const resources = entries.filter((entry) => entry.entryType === "resource");
		expect(resources.some((entry) => String(entry.name) === controlUrl)).toBe(
			true,
		);
		expect(resources.some((entry) => String(entry.name).includes(proof))).toBe(
			false,
		);
		expect(
			entries.some(
				(entry) =>
					entry.entryType === "http" &&
					JSON.stringify(entry).includes(controlPath),
			),
		).toBe(true);
		expect(entries.some((entry) => entry.entryType === "http2")).toBe(true);
		expect(signedReceipts.length === 1 && signedReceipts[0]).toBe(true);
		expect(reads.length === 1 && reads[0].includes(controlUrl)).toBe(true);
		expect(work.fetchMetrics.some((metric) => metric.url === controlUrl)).toBe(
			true,
		);
		expect(sawControlSpan).toBe(true);
		const telemetry = JSON.stringify(envelopes);
		expect(telemetry.includes("welcome_meta_phone_list_failed")).toBe(true);
		expect(telemetry.includes('"transaction":"telemetry fixture"')).toBe(true);
		const markers = [
			proof,
			accessToken,
			appSecret,
			privateText,
			"appsecret_proof",
			"phone_numbers",
			"graph.facebook.com",
		];
		const containsMarker = (text: string) =>
			markers.some((marker) => text.includes(marker));
		// Boolean assertions only: failing matchers must never print captured data.
		expect(containsMarker(JSON.stringify(entries))).toBe(false);
		expect(reads.some(containsMarker)).toBe(false);
		expect(containsMarker(JSON.stringify(work.fetchMetrics))).toBe(false);
		expect(containsMarker(telemetry)).toBe(false);
	} finally {
		observer.disconnect();
		target.origin = "";
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		await closeFixtures();
		await Sentry.close();
	}
});
