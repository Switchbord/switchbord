/**
 * Handler overhead micro-benchmark with in-memory fakes (no network): what the
 * Lambda adds on top of the S3 + SQS round trips. Target ACK p99 < 300 ms
 * (ADR Q §3.4); the code path itself must stay far below it.
 */
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	metaBody,
	postEvent,
	randomSecret,
	setupIngress,
	signBody,
} from "./testing";

const percentile = (sorted: readonly number[], p: number) =>
	sorted[
		Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
	] ?? Number.NaN;

const measure = async (
	run: () => Promise<{ statusCode: number }>,
	expectedStatus: number,
	iterations: number,
) => {
	for (let index = 0; index < Math.min(200, iterations); index += 1)
		await run();
	const samples: number[] = [];
	for (let index = 0; index < iterations; index += 1) {
		const started = performance.now();
		const response = await run();
		samples.push(performance.now() - started);
		if (response.statusCode !== expectedStatus) {
			throw new Error(`unexpected status ${response.statusCode}`);
		}
	}
	samples.sort((a, b) => a - b);
	const round = (value: number) => Math.round(value * 1000) / 1000;
	return {
		n: iterations,
		p50: round(percentile(samples, 50)),
		p95: round(percentile(samples, 95)),
		p99: round(percentile(samples, 99)),
		max: round(samples[samples.length - 1] ?? Number.NaN),
	};
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("handler overhead micro-benchmark (fakes)", () => {
	it("accepted and rejected deliveries stay far below the 300 ms ACK budget", async () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		const { handler, keySet } = setupIngress({ keys: 5 });
		let body = metaBody();
		body = JSON.stringify({
			...JSON.parse(body),
			padding: "p".repeat(3000 - body.length),
		});
		const signature = signBody(body, keySet.keys[4].appSecret);
		const forged = signBody(body, randomSecret());

		const accepted = await measure(
			() => handler(postEvent({ body, signature })),
			200,
			2000,
		);
		const rejected = await measure(
			() => handler(postEvent({ body, signature: forged })),
			401,
			2000,
		);
		console.info(
			`ingress bench (5 keys, ${Buffer.byteLength(body)} B body, fakes) ms: accepted ${JSON.stringify(accepted)} rejected ${JSON.stringify(rejected)}`,
		);
		expect(accepted.p99).toBeLessThan(50);
		expect(rejected.p99).toBeLessThan(50);
	}, 120_000);

	it("worst case: 64 keys × a 3 MiB body stays inside the request deadline", async () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		const { handler, keySet } = setupIngress({ keys: 64 });
		const body = Buffer.alloc(3 * 1024 * 1024, 0x61);
		const signature = signBody(body, keySet.keys[63].appSecret);
		const result = await measure(
			() => handler(postEvent({ body, base64: true, signature })),
			200,
			5,
		);
		console.info(
			`ingress worst case (64 keys, 3 MiB base64 body, fakes) ms: ${JSON.stringify(result)}`,
		);
		expect(result.max).toBeLessThan(8000);
	}, 120_000);
});
