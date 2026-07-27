import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// BORD-999: the dual-allowlist trap. A metric accepted by the telemetry route
// but missing from this adapter's ALLOWED_METRICS is dropped with a silent 204
// and never lands in client_performance_events — exactly how inbox_mount
// vanished for a week across v0.18.92–v0.18.94. Assert the two vocabularies
// stay in lockstep at the source level so a one-sided addition fails CI.

const readAllowedMetrics = (source: string): string[] => {
	const start = source.indexOf("const ALLOWED_METRICS");
	if (start === -1) throw new Error("ALLOWED_METRICS not found");
	const open = source.indexOf("[", start);
	const close = source.indexOf("]);", open);
	if (open === -1 || close === -1) throw new Error("ALLOWED_METRICS unparsed");
	return [...source.slice(open, close).matchAll(/"([a-z0-9_]+)"/g)]
		.map((m) => m[1])
		.sort();
};

const adapterSource = readFileSync(
	join(process.cwd(), "src/adapters/client-performance.ts"),
	"utf8",
);
const routeSource = readFileSync(
	join(process.cwd(), "../../apps/app/app/api/telemetry/performance/route.ts"),
	"utf8",
);

describe("client performance metric vocabulary", () => {
	it("keeps the adapter and telemetry route allowlists in lockstep", () => {
		expect(readAllowedMetrics(adapterSource)).toEqual(
			readAllowedMetrics(routeSource),
		);
	});

	it("allows the BORD-999 navigation-timing milestones", () => {
		const metrics = readAllowedMetrics(adapterSource);
		expect(metrics).toContain("nav_response_end");
		expect(metrics).toContain("nav_dom_interactive");
		expect(metrics).toContain("nav_dom_content_loaded");
	});
});
