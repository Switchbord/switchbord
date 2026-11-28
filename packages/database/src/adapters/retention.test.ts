import {
	EMBEDDED_SIGNUP_AUDIT_ACTION,
	EMBEDDED_SIGNUP_MARKER_ACTIONS,
} from "@repo/domain";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory PostgREST behind a real supabase-js client: the sweep's
// actual query strings (eq, lt, not.in, in, neq on a JSON path) are
// evaluated, not just the builder calls. Synthetic identifiers only.

type Row = Record<string, unknown> & { readonly id: string };
const tables: Record<string, Row[]> = {};

const fieldValue = (row: Row, key: string): unknown => {
	const [column, jsonField] = key.split("->>");
	const value = row[column as string];
	if (jsonField === undefined) return value;
	if (!value || typeof value !== "object") return null;
	const nested = (value as Record<string, unknown>)[jsonField];
	return nested === undefined || nested === null ? null : String(nested);
};

const parseList = (raw: string) =>
	raw
		.replace(/^\(|\)$/g, "")
		.split(",")
		.map((item) => item.trim().replace(/^"|"$/g, ""));

/** SQL semantics: a comparison with NULL never matches (so NOT never does). */
const matches = (row: Row, key: string, expression: string): boolean => {
	const value = fieldValue(row, key);
	const negated = expression.startsWith("not.");
	const body = negated ? expression.slice(4) : expression;
	const dot = body.indexOf(".");
	const op = body.slice(0, dot);
	const operand = body.slice(dot + 1);
	if (value === null || value === undefined) return false;
	let result: boolean;
	switch (op) {
		case "eq":
			result = String(value) === operand;
			break;
		case "neq":
			result = String(value) !== operand;
			break;
		case "lt":
			result = Date.parse(String(value)) < Date.parse(operand);
			break;
		case "in":
			result = parseList(operand).includes(String(value));
			break;
		default:
			throw new Error(`unsupported operator ${op}`);
	}
	return negated ? !result : result;
};

const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	const table = url.pathname.replace("/rest/v1/", "");
	const rows = tables[table] ?? [];
	const filters = [...url.searchParams.entries()].filter(
		([key]) => !["select", "order", "limit"].includes(key),
	);
	const selected = rows.filter((row) =>
		filters.every(([key, expression]) => matches(row, key, expression)),
	);
	const method = init?.method ?? "GET";
	if (method === "DELETE") {
		tables[table] = rows.filter((row) => !selected.includes(row));
		return new Response(null, { status: 204 });
	}
	if (method === "GET") {
		return new Response(JSON.stringify(selected), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	throw new Error(`unexpected ${method} ${url.pathname}`);
};

vi.mock("../admin-client", () => ({
	createAdminClient: () =>
		createClient("http://fake-postgrest.test", "fake-service-role", {
			auth: { persistSession: false, autoRefreshToken: false },
			global: { fetch: fakeFetch as typeof fetch },
		}),
}));

import { executeRetentionSweep } from "./retention";

const WORKSPACE = "workspace-retention-1";
const OTHER_WORKSPACE = "workspace-retention-2";
const PHONE = "1000000000000001";
const DAY = 24 * 60 * 60 * 1000;
const old = new Date(Date.now() - 90 * DAY).toISOString();
const recent = new Date(Date.now() - 2 * DAY).toISOString();

const audit = (
	id: string,
	action: string,
	metadata: Record<string, unknown> | null,
	options: { readonly createdAt?: string; readonly workspaceId?: string } = {},
): Row => ({
	id,
	workspace_id: options.workspaceId ?? WORKSPACE,
	action,
	resource_id: PHONE,
	metadata,
	created_at: options.createdAt ?? old,
});

const remainingAuditIds = () =>
	(tables.audit_logs ?? []).map((row) => row.id).sort();

beforeEach(() => {
	tables.workspaces = [
		{ id: WORKSPACE, retention_days: 30, data_retention_enabled: true },
		{
			id: OTHER_WORKSPACE,
			retention_days: null,
			data_retention_enabled: false,
		},
	];
	tables.messaging_events = [
		{ id: "event-old", workspace_id: WORKSPACE, created_at: old },
		{ id: "event-recent", workspace_id: WORKSPACE, created_at: recent },
	];
	tables.conversations = [
		{ id: "conversation-old", workspace_id: WORKSPACE, created_at: old },
	];
	tables.audit_logs = [
		// Embedded Signup markers past the cutoff: kept.
		audit("marker", EMBEDDED_SIGNUP_AUDIT_ACTION, {
			source: "embedded_signup",
		}),
		audit("es-attempt", "phone_registration_attempt", {
			source: "embedded_signup",
			outcome: "success",
		}),
		audit("es-registered", "phone_registered", { source: "embedded_signup" }),
		// The same actions from other sources past the cutoff: deleted.
		audit("settings-attempt", "phone_registration_attempt", {
			source: "settings",
			outcome: "success",
		}),
		audit("wizard-registered", "phone_registered", { source: "wizard" }),
		// Any other action past the cutoff, even with that source: deleted.
		audit("validate", "secrets.validate", { summary: "synthetic" }),
		audit("other-es-source", "settings.updated", {
			source: "embedded_signup",
		}),
		audit("no-metadata", "channel.updated", null),
		// Within the retention window: kept.
		audit("recent", "secrets.validate", {}, { createdAt: recent }),
		// Another workspace (retention off): untouched.
		audit(
			"other-workspace",
			"secrets.validate",
			{},
			{
				workspaceId: OTHER_WORKSPACE,
			},
		),
	];
});

describe("executeRetentionSweep", () => {
	it("keeps the Embedded Signup markers past the cutoff and still deletes everything else", async () => {
		const result = await executeRetentionSweep();

		expect(result.workspacesProcessed).toBe(1);
		expect(remainingAuditIds()).toEqual(
			[
				"es-attempt",
				"es-registered",
				"marker",
				"other-workspace",
				"recent",
			].sort(),
		);
		expect(tables.messaging_events?.map((row) => row.id)).toEqual([
			"event-recent",
		]);
		expect(tables.conversations).toEqual([]);
	});

	it("keeps exactly the actions the Settings lookup reads", () => {
		expect([...EMBEDDED_SIGNUP_MARKER_ACTIONS].sort()).toEqual(
			[
				EMBEDDED_SIGNUP_AUDIT_ACTION,
				"phone_registered",
				"phone_registration_attempt",
			].sort(),
		);
	});
});
