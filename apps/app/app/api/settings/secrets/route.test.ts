import { beforeEach, describe, expect, it, vi } from "vitest";

const { authorize, readPreview, savePair, getOverview, updateSecrets } =
	vi.hoisted(() => ({
		authorize: vi.fn(),
		readPreview: vi.fn(),
		savePair: vi.fn(),
		getOverview: vi.fn(),
		updateSecrets: vi.fn(),
	}));

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: authorize,
}));
vi.mock("@repo/database", () => ({
	readDiscoverySignerPreview: readPreview,
	savePairedDiscoveryToken: savePair,
	getSettingsOverview: getOverview,
	updateWorkspaceSecrets: updateSecrets,
}));

import { GET, POST } from "./route";

const workspaceId = "workspace-1";
const userId = "user-1";
const revision = "0123456789abcdef".repeat(4);
const token = { kind: "meta-access-token", value: "  fixture-token  " };
const signer = { kind: "webhook-signing-secret", value: "fixture-signer" };
const overview = { workspace: { id: workspaceId } };
const endpoint = "http://localhost/api/settings/secrets";
const previewRequest = () =>
	new Request(`${endpoint}?expectedWorkspaceId=${workspaceId}`);
const request = (body: unknown) =>
	new Request(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
const pairedRequest = () =>
	request({
		secrets: [token],
		expectedWorkspaceId: workspaceId,
		discoverySignerRevision: revision,
	});

beforeEach(() => {
	vi.resetAllMocks();
	authorize.mockResolvedValue({ userId, workspaceId });
});

it.each([
	["unauthenticated", 401],
	["forbidden", 403],
] as const)("guards both routes before any work: %s", async (error, status) => {
	authorize.mockRejectedValue(new Error(error));
	const post = pairedRequest();
	const parse = vi.spyOn(post, "json");
	const preview = await GET(previewRequest());
	expect(preview.headers.get("Cache-Control")).toBe("private, no-store");
	for (const response of [preview, await POST(post)]) {
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ error });
	}
	expect(parse).not.toHaveBeenCalled();
	expect(readPreview).not.toHaveBeenCalled();
	expect(savePair).not.toHaveBeenCalled();
	expect(updateSecrets).not.toHaveBeenCalled();
	expect(getOverview).not.toHaveBeenCalled();
});

describe("GET /api/settings/secrets", () => {
	it.each([
		null,
		{ maskedHint: "…1234", revision },
	])("returns only the workspace signer preview or null", async (discoverySigner) => {
		readPreview.mockResolvedValue(
			discoverySigner && { ...discoverySigner, internal: "not-public" },
		);
		const response = await GET(previewRequest());
		expect(authorize).toHaveBeenCalledExactlyOnceWith({
			existingMembershipOnly: true,
		});
		expect(readPreview).toHaveBeenCalledExactlyOnceWith(workspaceId);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ workspaceId, discoverySigner });
		expect(getOverview).not.toHaveBeenCalled();
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(savePair).not.toHaveBeenCalled();
	});

	it.each([
		[
			"discovery_pair_store_unavailable",
			503,
			"discovery_pair_store_unavailable",
		],
		[
			"discovery_pair_store_unavailable: private detail",
			500,
			"discovery_signer_preview_failed",
		],
	] as const)("sanitizes preview errors: %s", async (message, status, error) => {
		readPreview.mockRejectedValue(new Error(message));
		const response = await GET(previewRequest());
		expect(response.status).toBe(status);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ error });
	});
});

it("rejects a context-free legacy preview and pairing before credential access", async () => {
	const preview = await GET(new Request(endpoint));
	const save = await POST(
		request({ secrets: [token], discoverySignerRevision: revision }),
	);
	for (const response of [preview, save]) {
		expect(response.status).toBe(412);
		expect(await response.json()).toEqual({
			error: "discovery_workspace_changed",
		});
	}
	expect(preview.headers.get("Cache-Control")).toBe("private, no-store");
	expect(readPreview).not.toHaveBeenCalled();
	expect(savePair).not.toHaveBeenCalled();
	expect(updateSecrets).not.toHaveBeenCalled();
	expect(getOverview).not.toHaveBeenCalled();
});

describe("POST /api/settings/secrets", () => {
	it.each([
		{ label: "single token", secrets: [token] },
		{ label: "batch", secrets: [signer, token] },
	])("keeps an unpaired $label on the ordinary path", async ({ secrets }) => {
		updateSecrets.mockResolvedValue(overview);
		const response = await POST(request({ secrets }));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ overview });
		expect(updateSecrets).toHaveBeenCalledExactlyOnceWith({
			actorUserId: userId,
			workspaceId,
			secrets: secrets.map(({ kind, value }) => ({
				kind,
				value: value.trim(),
			})),
		});
		expect(savePair).not.toHaveBeenCalled();
		expect(readPreview).not.toHaveBeenCalled();
		expect(getOverview).not.toHaveBeenCalled();
	});

	it("saves only the pair against the submitted revision, then returns the legacy overview", async () => {
		getOverview.mockResolvedValue(overview);
		const response = await POST(pairedRequest());
		expect(savePair).toHaveBeenCalledExactlyOnceWith({
			workspaceId,
			actorUserId: userId,
			secret: token.value.trim(),
			discoverySignerRevision: revision,
		});
		expect(getOverview).toHaveBeenCalledExactlyOnceWith(workspaceId);
		expect(savePair).toHaveBeenCalledBefore(getOverview);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ overview });
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(readPreview).not.toHaveBeenCalled();
	});

	it.each([
		["empty revision", "", [token]],
		["short revision", revision.slice(1), [token]],
		["long revision", `${revision}0`, [token]],
		["padded revision", `${revision}\n`, [token]],
		["uppercase revision", revision.toUpperCase(), [token]],
		["non-hex revision", "g".repeat(64), [token]],
		["null revision", null, [token]],
		["missing revision with pairing context", undefined, [token]],
		["structured revision", { revision }, [token]],
		["no secret", revision, []],
		["other secret", revision, [signer]],
		["unknown kind", revision, [{ ...token, kind: "unknown" }]],
		["mixed batch", revision, [token, signer]],
		["duplicate token", revision, [token, token]],
		["blank token", revision, [{ ...token, value: "      " }]],
		["masked token", revision, [{ ...token, value: "  ••••last  " }]],
	] as const)("rejects %s without writing", async (_, discoverySignerRevision, secrets) => {
		const response = await POST(
			request({
				expectedWorkspaceId: workspaceId,
				discoverySignerRevision,
				secrets,
			}),
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "secret_update_failed" });
		expect(savePair).not.toHaveBeenCalled();
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(getOverview).not.toHaveBeenCalled();
	});

	it("rejects an unreadable JSON body without writing", async () => {
		const response = await POST(request(undefined));
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "secret_update_failed" });
		expect(savePair).not.toHaveBeenCalled();
		expect(updateSecrets).not.toHaveBeenCalled();
	});

	it.each([
		["discovery_signer_changed", 409, "discovery_signer_changed"],
		["discovery_credentials_changed", 409, "discovery_credentials_changed"],
		[
			"discovery_pair_store_unavailable",
			503,
			"discovery_pair_store_unavailable",
		],
		["discovery_signer_changed: private detail", 400, "secret_update_failed"],
		[
			"discovery_pair_store_unavailable: private detail",
			400,
			"secret_update_failed",
		],
	] as const)("handles paired-save error without fallback: %s", async (message, status, error) => {
		savePair.mockRejectedValue(new Error(message));
		const response = await POST(pairedRequest());
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ error });
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(getOverview).not.toHaveBeenCalled();
		expect(readPreview).not.toHaveBeenCalled();
	});

	it("does not retry a completed save when the overview fails", async () => {
		getOverview.mockRejectedValue(new Error("private detail"));
		const response = await POST(pairedRequest());
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "secret_update_failed" });
		expect(savePair).toHaveBeenCalledTimes(1);
		expect(updateSecrets).not.toHaveBeenCalled();
	});

	it.each([
		["supabase_db_url_missing", 503, "workspace_secret_store_unavailable"],
		["private detail", 400, "secret_update_failed"],
	] as const)("retains ordinary update error handling: %s", async (message, status, error) => {
		updateSecrets.mockRejectedValue(new Error(message));
		const response = await POST(request({ secrets: [signer] }));
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ error });
	});
});
