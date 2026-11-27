// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_WORKSPACE_COOKIE } from "@/lib/workspace-cookie";
import { createFakeSupabase } from "../../../../../../packages/database/src/adapters/__tests__/support/fake-supabase";
import {
	GET as previewSigner,
	POST as saveSettingsSecret,
} from "../../settings/secrets/route";
import { GET, POST } from "./route";

const {
	auth,
	cookies,
	createAdminClient,
	credentials,
	discover,
	signerPreview,
	savePair,
	updateSecrets,
	getOverview,
} = vi.hoisted(() => ({
	auth: vi.fn(),
	cookies: vi.fn(),
	createAdminClient: vi.fn(),
	credentials: vi.fn(),
	discover: vi.fn(),
	signerPreview: vi.fn(),
	savePair: vi.fn(),
	updateSecrets: vi.fn(),
	getOverview: vi.fn(),
}));
vi.mock("@repo/auth/server", () => ({ auth }));
vi.mock("next/headers", () => ({ cookies }));
vi.mock("../../../../../../packages/database/src/admin-client", () => ({
	createAdminClient,
}));
vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	resolvePhoneDiscoveryCredentials: credentials,
	readDiscoverySignerPreview: signerPreview,
	savePairedDiscoveryToken: savePair,
	updateWorkspaceSecrets: updateSecrets,
	getSettingsOverview: getOverview,
}));
vi.mock("./phone-discovery", async (importOriginal) => ({
	...(await importOriginal<typeof import("./phone-discovery")>()),
	discoverWelcomePhones: discover,
}));

const older = "10000000-0000-4000-8000-000000000001";
const newer = "10000000-0000-4000-8000-000000000002";
const unrelated = "10000000-0000-4000-8000-000000000003";
const userId = "operator";
const email = "operator@example.test";
const membership = (
	id: string,
	role: string,
	created: string,
	user = userId,
) => ({
	workspace_id: id,
	user_id: user,
	role,
	created_at: created,
	workspaces: { id },
});
const invite = (expires_at: string | null) => ({
	id: "invite",
	email,
	workspace_id: older,
	workspaces: { id: older },
	role: "admin",
	status: "pending",
	expires_at,
});
const setup = (
	seed: Parameters<typeof createFakeSupabase>[0],
	preferred?: string,
) => {
	const db = createFakeSupabase(seed);
	const rpc = vi
		.spyOn(db.admin, "rpc")
		.mockResolvedValue({ data: "admin", error: null });
	createAdminClient.mockReturnValue(db.admin);
	const selectWorkspace = (workspaceId?: string) =>
		cookies.mockResolvedValue({
			get: (key: string) =>
				key === CURRENT_WORKSPACE_COOKIE ? { value: workspaceId } : undefined,
		});
	selectWorkspace(preferred);
	return { db, rpc, selectWorkspace };
};
const settingsEndpoint = "http://localhost/api/settings/secrets";
const previewRequest = () =>
	new Request(`${settingsEndpoint}?expectedWorkspaceId=${older}`);
const secretRequest = (body: unknown) =>
	new Request(settingsEndpoint, {
		method: "POST",
		body: JSON.stringify(body),
	});
const adminMemberships = [
	membership(older, "admin", "2025-01-01"),
	membership(newer, "owner", "2025-02-01"),
];
const endpoint = "http://localhost/api/welcome/phones?wabaId=111";
const request = (view: "identity" | "picker" = "identity") =>
	new Request(view === "identity" ? `${endpoint}&view=identity` : endpoint);
const expectOnlyMembershipRead = ({ db, rpc }: ReturnType<typeof setup>) => {
	expect(db.calls).toEqual([{ table: "workspace_members", op: "select" }]);
	expect(rpc).not.toHaveBeenCalled();
};
const expectNoDiscovery = () => {
	expect(credentials).not.toHaveBeenCalled();
	expect(discover).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
};

describe("welcome phone discovery membership boundary", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("SWITCHBORD_DEMO_MODE", "0");
		vi.stubGlobal(
			"fetch",
			vi.fn(() => {
				throw new Error("unexpected network request");
			}),
		);
		auth.mockResolvedValue({
			userId,
			user: {
				email,
				email_confirmed_at: "2025-01-01",
				user_metadata: { first_name: "Operator" },
			},
		});
		credentials.mockResolvedValue({ accessToken: "synthetic" });
		discover.mockResolvedValue({ wabaId: "111", phones: [] });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it.each([
		["identity", null],
		["picker", null],
		["identity", "2000-01-01T00:00:00Z"],
		["picker", "2000-01-01T00:00:00Z"],
	] as const)("%s leaves a pending invitation (expiry %s) untouched", async (view, expiry) => {
		const fixture = setup({ workspace_invites: [invite(expiry)] }, older);
		const res = await GET(request(view));
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "forbidden" });
		expectOnlyMembershipRead(fixture);
		expectNoDiscovery();
	});

	it.each([
		{
			label: "pending invitation",
			seed: { workspace_members: [], workspace_invites: [invite(null)] },
		},
		{
			label: "expired invitation",
			seed: {
				workspace_members: [],
				workspace_invites: [invite("2000-01-01T00:00:00Z")],
			},
		},
		{
			label: "non-admin membership",
			seed: {
				workspace_members: [membership(older, "member", "2025-01-01")],
				workspace_invites: [],
			},
		},
	])("does not read or save Settings secrets for a $label", async ({
		seed,
	}) => {
		const fixture = setup(seed, older);
		const post = new Request("http://localhost/api/settings/secrets", {
			method: "POST",
			body: "{}",
		});
		const parse = vi.spyOn(post, "json");
		expect((await previewSigner(previewRequest())).status).toBe(403);
		expect((await saveSettingsSecret(post)).status).toBe(403);
		expect(parse).not.toHaveBeenCalled();
		expect(fixture.db.calls).toEqual(
			Array.from({ length: 2 }, () => ({
				table: "workspace_members",
				op: "select",
			})),
		);
		expect(fixture.rpc).not.toHaveBeenCalled();
		expect(signerPreview).not.toHaveBeenCalled();
		expect(savePair).not.toHaveBeenCalled();
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(getOverview).not.toHaveBeenCalled();
		expectNoDiscovery();
	});

	it("lets an existing admin explicitly pair a token in their workspace", async () => {
		const fixture = setup({ workspace_members: adminMemberships }, older);
		const revision = "a".repeat(64);
		const value = "example-input";
		const post = secretRequest({
			secrets: [{ kind: "meta-access-token", value }],
			discoverySignerRevision: revision,
			expectedWorkspaceId: older,
		});
		expect((await saveSettingsSecret(post)).status).toBe(200);
		expect(savePair).toHaveBeenCalledExactlyOnceWith({
			workspaceId: older,
			actorUserId: userId,
			secret: value,
			discoverySignerRevision: revision,
		});
		expect(getOverview).toHaveBeenCalledExactlyOnceWith(older);
		expect(updateSecrets).not.toHaveBeenCalled();
		expectOnlyMembershipRead(fixture);
		expectNoDiscovery();
	});

	it("allows an existing admin to preview the signer only in their workspace", async () => {
		const fixture = setup(
			{
				workspace_members: [membership(older, "admin", "2025-01-01")],
			},
			older,
		);
		signerPreview.mockResolvedValue(null);
		expect((await previewSigner(previewRequest())).status).toBe(200);
		expect(signerPreview).toHaveBeenCalledExactlyOnceWith(older);
		expectOnlyMembershipRead(fixture);
	});

	it("checks the displayed workspace even when the other tab selects a second admin membership", async () => {
		const { selectWorkspace, rpc } = setup(
			{ workspace_members: adminMemberships },
			older,
		);
		const signer = { revision: "a".repeat(64), maskedHint: "••••test" };
		signerPreview.mockResolvedValue(signer);
		const first = await previewSigner(previewRequest());
		expect(first.status).toBe(200);
		const { discoverySigner } = await first.json();
		expect(signerPreview).toHaveBeenCalledExactlyOnceWith(older);

		selectWorkspace(newer); // Same operator, same Settings view, new shared cookie.
		const secrets = [{ kind: "meta-access-token", value: crypto.randomUUID() }];
		const preview = await previewSigner(previewRequest());
		const save = await saveSettingsSecret(
			secretRequest({
				secrets,
				expectedWorkspaceId: older,
				discoverySignerRevision: discoverySigner.revision,
			}),
		);
		for (const response of [preview, save]) {
			expect(response.status).toBe(412);
			expect(await response.json()).toEqual({
				error: "discovery_workspace_changed",
			});
		}
		expect(signerPreview).toHaveBeenCalledTimes(1);
		expect(savePair).not.toHaveBeenCalled();
		expect(updateSecrets).not.toHaveBeenCalled();
		expect(getOverview).not.toHaveBeenCalled();

		// An ordinary member-authorized edit has no pairing preconditions.
		expect((await saveSettingsSecret(secretRequest({ secrets }))).status).toBe(
			200,
		);
		expect(updateSecrets).toHaveBeenCalledExactlyOnceWith({
			workspaceId: newer,
			actorUserId: userId,
			secrets,
		});
		expect(rpc).not.toHaveBeenCalled();
		expectNoDiscovery();
	});

	it("requires verified identity before reading memberships", async () => {
		auth.mockResolvedValue({ userId: null, user: null });
		const { db } = setup({}, older);
		expect((await GET(request())).status).toBe(401);
		expect(db.calls).toEqual([]);
		expectNoDiscovery();
	});

	it.each([
		"member",
		"billing",
		"user",
	])("denies a selected %s membership despite owning another workspace", async (role) => {
		const fixture = setup(
			{
				workspace_members: [
					membership(newer, "owner", "2025-02-01"),
					membership(older, role, "2025-01-01"),
				],
			},
			older,
		);
		expect((await GET(request())).status).toBe(403);
		expectOnlyMembershipRead(fixture);
		expectNoDiscovery();
	});

	it.each([
		["selected admin", older, older],
		["newest owner without cookie", undefined, newer],
		["newest owner with non-member cookie", unrelated, newer],
	] as const)("uses only the caller's membership: %s", async (_, preferred, workspaceId) => {
		const fixture = setup(
			{
				workspace_members: [
					membership(newer, "owner", "2025-02-01"),
					membership(older, "admin", "2025-01-01"),
					membership(unrelated, "owner", "2025-03-01", "another-user"),
				],
			},
			preferred,
		);
		const res = await GET(request());
		expect(res.status).toBe(200);
		expect(credentials).toHaveBeenCalledExactlyOnceWith(fixture.db.admin, {
			workspaceId,
			wabaId: "111",
		});
		expect(discover).toHaveBeenCalledOnce();
		expectOnlyMembershipRead(fixture);
	});

	it("preserves the onboarding POST invite path before validating save fields", async () => {
		const { rpc } = setup({ workspace_invites: [invite(null)] }, older);
		const res = await POST(
			new Request(request().url, { method: "POST", body: "{}" }),
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "missing_fields" });
		expect(rpc).toHaveBeenCalledWith("accept_workspace_invite", {
			target_invite_id: "invite",
			target_user_id: userId,
		});
		expectNoDiscovery();
	});
});
