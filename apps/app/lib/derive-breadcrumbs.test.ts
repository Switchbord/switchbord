import type { Route } from "next";
import { describe, expect, it } from "vitest";
import {
	deriveBreadcrumbs,
	prettifyBreadcrumbSegment,
} from "./derive-breadcrumbs";

describe("prettifyBreadcrumbSegment", () => {
	it("title-cases kebab-case slugs", () => {
		expect(prettifyBreadcrumbSegment("agent-runs")).toBe("Agent Runs");
		expect(prettifyBreadcrumbSegment("getting-started")).toBe(
			"Getting Started",
		);
	});

	it("truncates UUIDs", () => {
		expect(
			prettifyBreadcrumbSegment("123e4567-e89b-12d3-a456-426614174000"),
		).toBe("123e4567…");
	});
});

describe("deriveBreadcrumbs", () => {
	it("returns an empty array for the root path", () => {
		expect(deriveBreadcrumbs("/")).toEqual([]);
	});

	it("uses SEGMENT_LABELS for known segments and drops href on the last crumb", () => {
		expect(deriveBreadcrumbs("/settings/integrations/channels")).toEqual([
			{ label: "Settings", href: "/settings" },
			{ label: "Integrations", href: "/settings/integrations" },
			{ label: "Channels" },
		]);
	});

	it("prettifies unknown segments", () => {
		expect(deriveBreadcrumbs("/foo-bar")).toEqual([{ label: "Foo Bar" }]);
	});

	it("honors overrides while preserving the last-crumb-no-href rule", () => {
		const crumbs = deriveBreadcrumbs("/agents/abc123/config", {
			1: { label: "Support Agent" },
		});
		expect(crumbs).toEqual([
			{ label: "Agents", href: "/agents" },
			{ label: "Support Agent", href: "/agents/abc123" },
			{ label: "Config" },
		]);
	});

	it("respects an override href when provided", () => {
		const crumbs = deriveBreadcrumbs("/agents/abc123/config", {
			1: { label: "Support Agent", href: "/agents/abc123/runs" as Route },
		});
		expect(crumbs[1]).toEqual({
			label: "Support Agent",
			href: "/agents/abc123/runs",
		});
	});
});
