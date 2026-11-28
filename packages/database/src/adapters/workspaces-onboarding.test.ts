import {
	type CredentialStatus,
	EMBEDDED_SIGNUP_AUDIT_ACTION,
	mockChannelSettings,
	mockWorkspaceContext,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import {
	mayBeEmbeddedSignupWorkspace,
	readOnboardingMethod,
	resolveOnboardingStatus,
} from "./workspaces";

// Synthetic identifiers only.
const credential = (
	id: string,
	configured: boolean,
	validationStatus: CredentialStatus["validationStatus"] = "unknown",
): CredentialStatus => ({
	id: id as CredentialStatus["id"],
	label: id,
	description: id,
	source: "vault",
	managedBy: "workspace",
	configured,
	validationStatus,
});

const channel = {
	...mockChannelSettings,
	phoneNumberId: "1000000000000001",
	wabaId: "2000000000000001",
	phoneNumberE164: "+15550100",
};

// What Embedded Signup leaves behind: the token and the verify token, but no
// App Secret (Switchbord's Meta app signs the webhooks).
const embeddedSignupCredentials = [
	credential("meta-access-token", true),
	credential("meta-verify-token", true),
	credential("webhook-signing-secret", false),
];

const item = (status: ReturnType<typeof resolveOnboardingStatus>, id: string) =>
	status.checklist.find((entry) => entry.id === id);

describe("resolveOnboardingStatus", () => {
	it("keeps the App Secret required for a manual workspace", () => {
		const status = resolveOnboardingStatus({
			channel,
			credentials: embeddedSignupCredentials,
			workspace: mockWorkspaceContext,
		});
		expect(status.method).toBe("manual");
		expect(item(status, "webhook-signing-secret")?.complete).toBe(false);
		expect(status.completedCount).toBe(status.totalCount - 1);
	});

	it("does not block an Embedded Signup workspace on an App Secret it cannot have", () => {
		const status = resolveOnboardingStatus({
			channel,
			credentials: embeddedSignupCredentials,
			workspace: mockWorkspaceContext,
			method: "embedded_signup",
		});
		expect(status.method).toBe("embedded_signup");
		expect(item(status, "webhook-signing-secret")).toMatchObject({
			complete: true,
			description: expect.stringContaining("Embedded Signup"),
		});
		expect(status.completedCount).toBe(status.totalCount);
		// Overall completion still needs a validated token, for both methods.
		expect(status.complete).toBe(false);
		expect(
			resolveOnboardingStatus({
				channel,
				credentials: [
					credential("meta-access-token", true, "valid"),
					...embeddedSignupCredentials.slice(1),
				],
				workspace: mockWorkspaceContext,
				method: "embedded_signup",
			}).complete,
		).toBe(true);
	});

	it("still requires the token and verify token for Embedded Signup", () => {
		const status = resolveOnboardingStatus({
			channel,
			credentials: [],
			workspace: mockWorkspaceContext,
			method: "embedded_signup",
		});
		expect(item(status, "meta-access-token")?.complete).toBe(false);
		expect(item(status, "meta-verify-token")?.complete).toBe(false);
	});
});

describe("mayBeEmbeddedSignupWorkspace", () => {
	it("looks up the method only for a token without an App Secret", () => {
		expect(mayBeEmbeddedSignupWorkspace(embeddedSignupCredentials)).toBe(true);
		expect(
			mayBeEmbeddedSignupWorkspace([
				credential("meta-access-token", true),
				credential("webhook-signing-secret", true),
			]),
		).toBe(false);
		expect(mayBeEmbeddedSignupWorkspace([])).toBe(false);
	});
});

describe("readOnboardingMethod", () => {
	const PHONE = "1000000000000001";
	const admin = (result: unknown) => {
		const tables: string[] = [];
		const filters: unknown[][] = [];
		const query = {
			select: () => query,
			eq: (...args: unknown[]) => {
				filters.push(["eq", ...args]);
				return query;
			},
			in: (...args: unknown[]) => {
				filters.push(["in", ...args]);
				return query;
			},
			limit: async () => result,
		};
		return {
			client: {
				from: (table: string) => {
					tables.push(table);
					return query;
				},
			} as unknown as SupabaseClient<Database>,
			tables,
			filters,
		};
	};

	it("reads only server-written audit rows for the default number", async () => {
		const { client, tables, filters } = admin({
			data: [{ id: 1 }],
			error: null,
		});
		expect(await readOnboardingMethod(client, "workspace-1", PHONE)).toBe(
			"embedded_signup",
		);
		// audit_logs: no client DML since BORD-1085. onboarding_events (member
		// writable) is never consulted.
		expect(tables).toEqual(["audit_logs"]);
		expect(filters).toEqual([
			["eq", "workspace_id", "workspace-1"],
			[
				"in",
				"action",
				[
					EMBEDDED_SIGNUP_AUDIT_ACTION,
					"phone_registration_attempt",
					"phone_registered",
				],
			],
			["eq", "resource_id", PHONE],
			["eq", "metadata->>source", "embedded_signup"],
		]);
	});

	it("is manual when no marker exists for that number", async () => {
		expect(
			await readOnboardingMethod(
				admin({ data: [], error: null }).client,
				"workspace-1",
				PHONE,
			),
		).toBe("manual");
	});

	it("is manual without a real default number, and does not query", async () => {
		const { client, tables } = admin({ data: [{ id: 1 }], error: null });
		expect(await readOnboardingMethod(client, "workspace-1", "")).toBe(
			"manual",
		);
		expect(await readOnboardingMethod(client, "workspace-1", "12a")).toBe(
			"manual",
		);
		expect(tables).toEqual([]);
	});

	it("reports a failed read as null (unknown), never as a verdict", async () => {
		expect(
			await readOnboardingMethod(
				admin({ data: null, error: { message: "synthetic" } }).client,
				"workspace-1",
				PHONE,
			),
		).toBeNull();
		const throwing = {
			from: () => {
				throw new Error("synthetic");
			},
		} as unknown as SupabaseClient<Database>;
		expect(
			await readOnboardingMethod(throwing, "workspace-1", PHONE),
		).toBeNull();
	});

	it("flags the overview when the method fell back after a failed read", () => {
		const status = resolveOnboardingStatus({
			channel,
			credentials: embeddedSignupCredentials,
			workspace: mockWorkspaceContext,
			method: "manual",
			methodLookupFailed: true,
		});
		expect(status).toMatchObject({
			method: "manual",
			methodLookupFailed: true,
		});
		expect(
			resolveOnboardingStatus({
				channel,
				credentials: embeddedSignupCredentials,
				workspace: mockWorkspaceContext,
			}).methodLookupFailed,
		).toBeUndefined();
	});
});
