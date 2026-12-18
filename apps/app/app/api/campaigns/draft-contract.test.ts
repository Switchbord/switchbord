// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_WORKSPACE_COOKIE } from "@/lib/workspace-cookie";
import { GET } from "./catalog/route";
import { POST } from "./route";

// Exercise the real membership resolver, catalog, asset verifier and draft
// insert through Supabase JS. Only the auth session and transport are fakes.
const { auth, cookies, createAdminClient } = vi.hoisted(() => ({
	auth: vi.fn(),
	cookies: vi.fn(),
	createAdminClient: vi.fn(),
}));
vi.mock("@repo/auth/server", () => ({ auth }));
vi.mock("next/headers", () => ({ cookies }));
vi.mock("../../../../../packages/database/src/admin-client", () => ({
	createAdminClient,
}));
vi.mock("../../../../../packages/database/src/broadcast", () => ({
	broadcastEvent: vi.fn(),
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

const workspace = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const origin = "https://app.example.test";
const key = `${workspace}/hero.png`;
const link = `${origin}/api/media/workspace-assets/${key}`;
const channel = {
	workspace_id: workspace,
	id: "sender",
	provider: "meta_whatsapp_cloud",
	is_active: true,
	waba_id: "123",
	phone_number_id: "456",
	phone_number_e164: "+15550001",
	display_name: "Main",
};
const header = { type: "HEADER", format: "IMAGE" };
const body = { type: "BODY", text: "Hello {{1}}" };
const buttons = {
	type: "BUTTONS",
	buttons: [
		{ type: "URL", text: "Website", url: "https://example.test/" },
		{ type: "QUICK_REPLY", text: "Call me" },
		{ type: "QUICK_REPLY", text: "Non contattatemi" },
	],
};
const template = {
	workspace_id: workspace,
	id: "approved",
	channel_id: channel.id,
	name: "news",
	locale: "it",
	category: "marketing",
	status: "approved",
	workspace_hidden: false,
	variables: [],
	preview: "",
	current_version_id: "rev-1",
	components: [header, body, buttons],
};
const image = {
	type: "header",
	parameters: [{ type: "image", image: { link } }],
};
const reply = (index: number, payload: string) => ({
	type: "button",
	sub_type: "quick_reply",
	index,
	parameters: [{ type: "payload", payload }],
});
const call = reply(1, "positive_call_request");
const stop = reply(2, "marketing_opt_out");
const sales = {
	label: "Call me",
	actions: [{ type: "open_conversation", queue: "sales" }],
};
const optOut = {
	label: "Non contattatemi",
	actions: [{ type: "record_opt_out", reason: "marketing_button" }],
};
const routes = { positive_call_request: sales, marketing_opt_out: optOut };
const binding = {
	templateId: template.id,
	templateName: template.name,
	locale: template.locale,
	variables: [{ component: "body", index: 0, source: "contact.name" }],
	runtimeComponents: [image, call, stop],
};
const save = (payload: unknown) =>
	POST(
		new Request(`${origin}/api/campaigns`, {
			method: "POST",
			body: JSON.stringify(payload),
			headers: { "Content-Type": "application/json" },
		}),
	);

type Row = Record<string, unknown>;
const writes: Row[] = [];
const calls: string[] = [];
let activeWorkspace = workspace;
let members: Row[] = [];
let selectedTemplate = template;
let hasAsset = true;
const sdkFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	const table = url.pathname.split("/").at(-1);
	const params = url.searchParams;
	calls.push(`${init?.method} ${table}`);
	if (init?.method === "POST" && table === "campaigns") {
		const row = JSON.parse(String(init.body));
		writes.push(row);
		return Response.json({ id: "draft", ...row }, { status: 201 });
	}
	if (init?.method !== "GET") throw new Error("unexpected write");
	if (table === "workspace_members" && params.get("user_id") === "eq.operator")
		return Response.json(members);
	if (table === "workspace_invites") return Response.json([]);
	if (params.get("workspace_id") !== `eq.${activeWorkspace}`)
		return Response.json({ message: "unscoped read" }, { status: 400 });
	const local = activeWorkspace === workspace;
	if (
		table === "asset_files" &&
		params.get("asset_type") === "eq.image" &&
		params.get("storage_key")?.includes(key)
	) {
		return Response.json(
			local && hasAsset
				? [
						{
							bucket: "workspace-assets",
							storage_key: key,
							content_type: "image/png",
						},
					]
				: [],
		);
	}
	if (table !== "channels" && table !== "templates")
		throw new Error("unexpected table");
	const rows = local ? [table === "channels" ? channel : selectedTemplate] : [];
	return Response.json(rows, {
		headers: { "content-range": `0-0/${rows.length}` },
	});
};

const select = async () => {
	const catalog = await GET();
	expect(catalog.status).toBe(200);
	const { senders } = await catalog.json();
	const sender = senders[0];
	const chosen = sender.templates[0];
	return {
		name: "News",
		channelId: sender.id,
		templateId: chosen.id,
		selectionToken: chosen.selectionToken,
		templateBinding: binding,
		responseRoutes: routes,
		audienceDefinition: { kind: "tags", tagIds: ["selected"] },
		launchConversationLabels: ["campaign"],
		launchSafety: { maxRecipients: 50, requireDryRun: true },
	};
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw new Error("unexpected network request");
		}),
	);
	vi.stubEnv("SWITCHBORD_DEMO_MODE", "0");
	writes.length = calls.length = 0;
	activeWorkspace = workspace;
	members = [
		{ role: "member", workspaces: { id: workspace } },
		{ role: "admin", workspaces: { id: other } },
	];
	hasAsset = true;
	selectedTemplate = template;
	auth.mockResolvedValue({
		userId: "operator",
		user: { email: "member@example.test", email_confirmed_at: "2026-03-01" },
	});
	cookies.mockResolvedValue({
		get: (name: string) =>
			name === CURRENT_WORKSPACE_COOKIE
				? { value: activeWorkspace }
				: undefined,
	});
	createAdminClient.mockReturnValue(
		createClient("https://postgrest.test", "fixture", {
			auth: { autoRefreshToken: false, persistSession: false },
			global: { fetch: sdkFetch as typeof fetch },
		}),
	);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("campaign catalog → draft contract", () => {
	it.each([
		"owner",
		"admin",
		"user",
		"member",
		"billing",
	])("keeps existing settings access for active %s memberships", async (role) => {
		members = [{ role, workspaces: { id: workspace } }];
		expect((await GET()).status).toBe(200);
		expect([...calls].sort()).toEqual([
			"GET channels",
			"GET templates",
			"GET workspace_members",
		]);
	});
	it.each([
		{ rows: [] },
		{ rows: [{ role: "unknown", workspaces: { id: workspace } }] },
	])("never resolves invites or preloads settings without an existing permitted membership (%#)", async ({
		rows,
	}) => {
		members = rows;
		expect((await GET()).status).toBe(403);
		expect(
			(await save({ name: "Draft", templateId: template.id })).status,
		).toBe(403);
		expect(calls).toEqual(["GET workspace_members", "GET workspace_members"]);
		expect(writes).toEqual([]);
	});
	it("saves verified IMAGE + BODY + two indexed quick replies after a static link", async () => {
		const payload = await select();
		const response = await save(payload);
		expect(response.status).toBe(201);
		expect(payload.selectionToken).toMatch(/^[a-f0-9]{64}$/);
		expect(await response.json()).toMatchObject({
			campaign: {
				id: "draft",
				status: "draft",
				queuedCount: 0,
				messageTemplate: "news",
			},
		});
		expect(writes).toEqual([
			{
				workspace_id: workspace,
				channel_id: "sender",
				template_id: "approved",
				status: "draft",
				name: "News",
				audience: "tags",
				send_start_at: null,
				metadata: {
					templateBinding: binding,
					responseRoutes: routes,
					audienceDefinition: payload.audienceDefinition,
					launchConversationLabels: ["campaign"],
					launchSafety: {
						...payload.launchSafety,
						requireRenderedBodySanityCheck: true,
					},
				},
			},
		]);
		const reads = ["GET workspace_members", "GET channels", "GET templates"];
		expect(calls.at(-1)).toBe("POST campaigns");
		expect([...calls].sort()).toEqual(
			[...reads, ...reads, "GET asset_files", "POST campaigns"].sort(),
		);
	});
	it.each([
		"positive_update",
		"positive_call_request",
		"positive_options",
		"just_curious",
		"think_later",
	])("binds %s and opt-out without a header or storage lookup", async (id) => {
		selectedTemplate = { ...template, components: [body, buttons] };
		const payload = await select();
		const response = await save({
			...payload,
			templateBinding: { ...binding, runtimeComponents: [reply(1, id), stop] },
			responseRoutes: { [id]: sales, marketing_opt_out: optOut },
		});
		expect(response.status).toBe(201);
		expect(calls).not.toContain("GET asset_files");
		expect(writes).toHaveLength(1);
	});
	it.each([
		[
			"unapproved index",
			[image, reply(0, "positive_call_request"), stop],
			routes,
		],
		["duplicate index", [image, call, reply(1, "marketing_opt_out")], routes],
		[
			"duplicate payload",
			[image, call, reply(2, "positive_call_request")],
			routes,
		],
		["missing opt-out button", [image, call], { positive_call_request: sales }],
		["missing runtime buttons", [image], {}],
		["no matching route", [image, call, stop], { marketing_opt_out: optOut }],
		["extra route", [image, call, stop], { ...routes, just_curious: sales }],
		[
			"edited label",
			[image, call, stop],
			{ ...routes, positive_call_request: { ...sales, label: "Other" } },
		],
		[
			"additional action",
			[image, call, stop],
			{
				...routes,
				positive_call_request: {
					...sales,
					actions: [
						...sales.actions,
						{ type: "start_journey", journeyKey: "unsafe" },
					],
				},
			},
		],
		[
			"different queue",
			[image, call, stop],
			{
				...routes,
				positive_call_request: {
					...sales,
					actions: [{ type: "open_conversation", queue: "other" }],
				},
			},
		],
		[
			"wrong opt-out action",
			[image, call, stop],
			{ ...routes, marketing_opt_out: { ...optOut, actions: sales.actions } },
		],
		[
			"opt-out rerouted as lead",
			[image, call, reply(2, "think_later")],
			{
				positive_call_request: sales,
				think_later: { ...sales, label: optOut.label },
			},
		],
		[
			"legacy route id outside composer",
			[image, reply(1, "futura_not_booked"), stop],
			{ futura_not_booked: sales, marketing_opt_out: optOut },
		],
	] as const)("rejects %s without writing", async (_label, runtimeComponents, responseRoutes) => {
		const payload = await select();
		const response = await save({
			...payload,
			templateBinding: { ...binding, runtimeComponents },
			responseRoutes,
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "campaign_template_components_invalid",
		});
		expect(writes).toEqual([]);
	});
	it("still verifies the workspace asset with quick replies present", async () => {
		const payload = await select();
		hasAsset = false;
		const response = await save(payload);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "image_header_asset_not_found",
		});
		expect(writes).toEqual([]);
	});
	it("rejects a same-slot edit between GET and POST", async () => {
		const payload = await select();
		selectedTemplate = {
			...template,
			components: [header, { ...body, text: "Changed {{1}}" }, buttons],
		};
		const response = await save(payload);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "campaign_selection_stale",
		});
		expect(writes).toEqual([]);
	});
	it("keeps an exact single-sender legacy draft but rejects unrelated response actions", async () => {
		selectedTemplate = { ...template, components: [body] };
		const legacy = {
			name: "Legacy",
			templateId: template.id,
			templateBinding: { ...binding, runtimeComponents: undefined },
		};
		expect((await save({ ...legacy, responseRoutes: routes })).status).toBe(
			409,
		);
		expect(writes).toEqual([]);
		expect((await save(legacy)).status).toBe(201);
		expect(writes).toEqual([
			expect.objectContaining({
				channel_id: channel.id,
				template_id: template.id,
				status: "draft",
				send_start_at: null,
			}),
		]);
	});
	it("does not downgrade a quick reply draft to the legacy path if both sender and token are dropped", async () => {
		const payload = await select();
		const response = await save({
			...payload,
			channelId: undefined,
			selectionToken: undefined,
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "campaign_template_components_invalid",
		});
		expect(writes).toEqual([]);
	});
	it("never writes a selection after a workspace cookie change", async () => {
		selectedTemplate = { ...template, components: [body, buttons] };
		const payload = await select();
		activeWorkspace = other;
		const response = await save({
			...payload,
			workspaceId: workspace,
			templateBinding: { ...binding, runtimeComponents: [call, stop] },
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "campaign_sender_unavailable",
		});
		expect(writes).toEqual([]);
	});
});
