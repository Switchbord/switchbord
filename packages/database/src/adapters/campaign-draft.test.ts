import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCampaign, listCampaignCatalog } from "../impl";

// Real SDK, in-memory PostgREST transport. Only the campaigns insert is allowed.
type Row = Record<string, unknown>;
const channels: Row[] = [];
const templates: Row[] = [];
const writes: Row[] = [];
const reads: URL[] = [];
let failedTable = "";
const fetchFixture = async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	const table = url.pathname.split("/").at(-1);
	if (init?.method === "POST" && table === "campaigns") {
		const row = JSON.parse(String(init.body));
		writes.push(row);
		return Response.json({ ...row, id: "draft" }, { status: 201 });
	}
	if (
		init?.method !== "GET" ||
		(table !== "channels" && table !== "templates")
	) {
		throw new Error(`unexpected access: ${table}`);
	}
	reads.push(url);
	if (table === failedTable)
		return Response.json({ message: "fixture failure" }, { status: 400 });
	const qs = url.searchParams;
	const rows = (table === "channels" ? channels : templates).filter((row) =>
		[...qs.entries()].every(
			([key, filter]) =>
				["offset", "limit", "order", "select"].includes(key) ||
				`eq.${row[key]}` === filter,
		),
	);
	const offset = Number(qs.get("offset"));
	const limit = Math.min(Number(qs.get("limit") ?? 1000), 1000);
	const selected = qs.get("select")?.split(",") ?? [];
	const page = rows
		.slice(offset, offset + limit)
		.map((row) => Object.fromEntries(selected.map((key) => [key, row[key]])));
	return Response.json(page, {
		headers: {
			"content-range": `${offset}-${offset + page.length - 1}/${rows.length}`,
		},
	});
};

vi.mock("../admin-client", () => ({
	createAdminClient: () =>
		createClient("http://postgrest.test", "fixture", {
			auth: { autoRefreshToken: false, persistSession: false },
			global: { fetch: fetchFixture as typeof fetch },
		}),
}));
vi.mock("../broadcast", () => ({ broadcastEvent: vi.fn() }));

const channel = {
	workspace_id: "ws",
	id: "a",
	provider: "meta_whatsapp_cloud",
	is_active: true,
	waba_id: "100",
	phone_number_id: "10",
	phone_number_e164: "+15550000001",
	display_name: "One",
	metadata: { private: "never expose" },
};
const body = { type: "BODY", text: "A static body" };
const template = {
	workspace_id: "ws",
	id: "t1",
	channel_id: "a",
	meta_template_id: "201",
	current_version_id: "revision-one",
	updated_at: "2026-01-02T00:00:00.000Z",
	name: "sale",
	locale: "en_US",
	category: "marketing",
	status: "approved",
	workspace_hidden: false,
	variables: [],
	preview: "",
	components: [body],
	last_synced_at: "2026-01-02T00:00:00.000Z",
};
const binding = {
	templateId: "t1",
	templateName: "sale",
	locale: "en_US",
	variables: [],
};
const draft = {
	workspaceId: "ws",
	name: "Draft",
	templateId: "t1",
	channelId: "b",
	metadata: {
		templateBinding: binding,
		launchConversationLabels: ["campaign", "Wave"],
	},
};

beforeEach(() => {
	channels.length = templates.length = writes.length = reads.length = 0;
	failedTable = "";
	channels.push(
		channel,
		{
			...channel,
			id: "b",
			display_name: "Two",
			phone_number_id: "11",
			phone_number_e164: "+15550000002",
		},
		{ ...channel, id: "c", waba_id: "200", phone_number_id: "12" },
		{ ...channel, id: "other", workspace_id: "foreign" },
		{ ...channel, id: "inactive", is_active: false },
		{ ...channel, id: "widget", provider: "website_widget" },
		{ ...channel, id: "unconfigured", waba_id: " " },
		{ ...channel, id: "no-phone", phone_number_id: "" },
	);
	templates.push(
		template,
		{ ...template, id: "other-locale", locale: "it" },
		{ ...template, id: "other-waba", channel_id: "c" },
		{ ...template, id: "unbound", channel_id: null },
		{ ...template, id: "hidden", workspace_hidden: true },
		{ ...template, id: "pending", status: "pending_approval" },
		{ ...template, id: "foreign-owner", channel_id: "other" },
		{ ...template, id: "foreign", workspace_id: "foreign" },
	);
});

const selectedDraft = async (channelId = draft.channelId) => {
	const senders = await listCampaignCatalog("ws");
	const selected = senders
		.find((s) => s.id === channelId)
		?.templates.find((t) => t.id === draft.templateId);
	if (!selected) throw new Error("fixture template unavailable");
	reads.length = 0;
	return { ...draft, channelId, selectionToken: selected.selectionToken };
};

describe("campaign catalog", () => {
	it("scopes both reads and shares approved, visible template components only within the sender WABA", async () => {
		const senders = await listCampaignCatalog("ws");
		expect(
			senders.map((s) => [s.id, s.templates.map((t) => t.id).sort()]),
		).toEqual([
			["a", ["other-locale", "t1"]],
			["b", ["other-locale", "t1"]],
			["c", ["other-waba"]],
		]);
		expect(senders[1]).toEqual({
			id: "b",
			label: expect.stringContaining("+15550000002"),
			wabaId: "100",
			templates: expect.arrayContaining([
				expect.objectContaining({
					id: "t1",
					locale: "en_US",
					selectionToken: expect.stringMatching(/^[a-f0-9]{64}$/),
					components: [body],
				}),
			]),
		});
		for (const { searchParams } of reads) {
			expect(searchParams.get("workspace_id")).toBe("eq.ws");
			expect(searchParams.get("select")).not.toMatch(
				/\*|metadata|credential|secret/,
			);
		}
	});

	it("keeps templates owned by an inactive local Meta channel only for senders on the same WABA", async () => {
		channels[0] = { ...channel, is_active: false };
		const senders = await listCampaignCatalog("ws");
		expect(senders.map((s) => s.id)).toEqual(["b", "c"]);
		expect(senders[0]?.templates.map((t) => t.id)).toContain("t1");
		expect(senders[1]?.templates.map((t) => t.id)).not.toContain("t1");
		const input = await selectedDraft();
		await createCampaign(input);
		expect(writes[0]).toMatchObject({ channel_id: "b", template_id: "t1" });
		channels[0] = { ...channels[0], workspace_id: "foreign" };
		await expect(createCampaign(input)).rejects.toThrow(
			"campaign_template_unavailable",
		);
		expect(writes).toHaveLength(1);
	});

	it("loads the entire catalog in deterministic pages", async () => {
		templates.length = 0;
		for (let n = 0; n < 1007; n++)
			templates.push({ ...template, id: `t${n}`, name: `sale_${n}` });
		const [sender] = await listCampaignCatalog("ws");
		expect(new Set(sender?.templates.map((t) => t.id)).size).toBe(1007);
		const pages = reads.filter((r) => r.pathname.endsWith("/templates"));
		expect(pages.length).toBeGreaterThan(1);
		for (const page of pages)
			expect(page.searchParams.get("order")).toContain("id.asc");
	});

	it("keeps component definitions without provider handles or nested credentials", async () => {
		const header = { type: "HEADER", format: "IMAGE" };
		const button = { type: "QUICK_REPLY", text: "Contact me" };
		templates[0] = {
			...template,
			components: [
				{ ...header, example: { header_handle: ["private"] } },
				body,
				{ type: "BUTTONS", buttons: [{ ...button, access_token: "private" }] },
			],
		};
		const [sender] = await listCampaignCatalog("ws");
		expect(sender?.templates.find((t) => t.id === "t1")?.components).toEqual([
			header,
			body,
			{ type: "BUTTONS", buttons: [button] },
		]);
	});

	it("never falls back to another workspace when no sender exists", async () => {
		expect(await listCampaignCatalog("empty")).toEqual([]);
		await expect(
			createCampaign({ ...draft, workspaceId: "empty", channelId: undefined }),
		).rejects.toThrow("campaign_sender_unavailable");
		expect(writes).toHaveLength(0);
	});

	it.each([
		"templates",
		"channels",
	])("does not mask %s errors as an empty catalog", async (table) => {
		failedTable = table;
		await expect(listCampaignCatalog("ws")).rejects.toThrow();
	});
});

describe("createCampaign", () => {
	it("inserts only a draft for the selected second sender and exact template, retaining labels", async () => {
		const result = await createCampaign(await selectedDraft());
		expect(writes[0]).not.toHaveProperty("selectionToken");
		expect(writes).toEqual([
			expect.objectContaining({
				workspace_id: "ws",
				channel_id: "b",
				template_id: "t1",
				status: "draft",
				send_start_at: null,
				metadata: draft.metadata,
			}),
		]);
		expect(result).toMatchObject({
			status: "draft",
			messageTemplate: "sale",
			metadata: draft.metadata,
		});
		expect(
			reads
				.find((r) => r.pathname.endsWith("/templates"))
				?.searchParams.get("id"),
		).toBe("eq.t1");
	});

	it("allows omission only for one eligible sender, never an unscoped template", async () => {
		channels.splice(1, 2);
		const legacy = { workspaceId: "ws", name: "Legacy", templateId: "t1" };
		await createCampaign(legacy);
		expect(writes[0]).toMatchObject({
			channel_id: "a",
			template_id: "t1",
			status: "draft",
			send_start_at: null,
		});
		await expect(
			createCampaign({ ...legacy, templateId: "unbound" }),
		).rejects.toThrow("campaign_template_unavailable");
		expect(writes).toHaveLength(1);
	});

	it.each([
		"other",
		"inactive",
		"widget",
		"unconfigured",
		"no-phone",
		"missing",
		"",
		undefined,
	])("rejects inactive, foreign, invalid or ambiguous sender %s", async (channelId) => {
		await expect(createCampaign({ ...draft, channelId })).rejects.toThrow(
			"campaign_sender_unavailable",
		);
		expect(writes).toHaveLength(0);
	});

	it.each([
		"other-waba",
		"unbound",
		"hidden",
		"pending",
		"foreign-owner",
		"foreign",
		"missing",
	])("rejects ineligible template %s", async (templateId) => {
		await expect(
			createCampaign({
				...draft,
				templateId,
				metadata: { templateBinding: { ...binding, templateId } },
			}),
		).rejects.toThrow("campaign_template_unavailable");
		expect(writes).toHaveLength(0);
	});

	it.each([
		{ templateId: "other-waba" },
		{ locale: "it" },
		{ templateName: "different" },
	])("rejects conflicting metadata %j", async (conflict) => {
		await expect(
			createCampaign({
				...draft,
				metadata: { templateBinding: { ...binding, ...conflict } },
			}),
		).rejects.toThrow("campaign_template_unavailable");
		expect(writes).toHaveLength(0);
	});

	it("rechecks approval after catalog load", async () => {
		const selected = await selectedDraft();
		templates[0] = { ...template, status: "paused" };
		await expect(createCampaign(selected)).rejects.toThrow(
			"campaign_template_unavailable",
		);
		expect(writes).toHaveLength(0);
	});

	it("does not switch senders when the selected phone's WABA changes after catalog load", async () => {
		const selected = await selectedDraft();
		channels[1] = { ...channels[1], waba_id: "200" };
		await expect(createCampaign(selected)).rejects.toThrow(
			"campaign_template_unavailable",
		);
		expect(writes).toHaveLength(0);
	});

	it("rejects missing and same-WABA sister sender tokens", async () => {
		const other = await selectedDraft("a");
		const selected = await selectedDraft();
		expect(other.selectionToken).not.toEqual(selected.selectionToken);
		await expect(createCampaign(draft)).rejects.toThrow(
			"campaign_selection_stale",
		);
		await expect(
			createCampaign({ ...draft, selectionToken: other.selectionToken }),
		).rejects.toThrow("campaign_selection_stale");
		expect(writes).toHaveLength(0);
	});

	it.each([
		[
			"provider phone id",
			() => {
				channels[1] = { ...channels[1], phone_number_id: "42" };
			},
		],
		[
			"display phone",
			() => {
				channels[1] = { ...channels[1], phone_number_e164: "+155****0042" };
			},
		],
		[
			"both owner and sender WABAs",
			() => {
				for (const n of [0, 1])
					channels[n] = { ...channels[n], waba_id: "999" };
			},
		],
		[
			"owner on the same WABA",
			() => {
				templates[0] = { ...template, channel_id: "b" };
			},
		],
		[
			"revision only",
			() => {
				templates[0] = { ...template, current_version_id: "revision-two" };
			},
		],
		[
			"provider identity",
			() => {
				templates[0] = { ...template, meta_template_id: "301" };
			},
		],
		[
			"revision timestamp",
			() => {
				templates[0] = { ...template, updated_at: "2026-05-02T00:00:00.000Z" };
			},
		],
		[
			"same-slot body",
			() => {
				templates[0] = {
					...template,
					components: [{ ...body, text: "Other copy" }],
				};
			},
		],
		[
			"raw components before public projection",
			() => {
				templates[0] = {
					...template,
					components: [{ ...body, example: { body_text: [["private"]] } }],
				};
			},
		],
	] as const)("rejects stale %s before insert even when the new selection is eligible", async (_label, change) => {
		const input = await selectedDraft();
		change();
		await expect(createCampaign(input)).rejects.toThrow(
			"campaign_selection_stale",
		);
		expect(writes).toHaveLength(0);
		await createCampaign(await selectedDraft());
		expect(writes).toHaveLength(1);
	});

	it("accepts static text, phone and link buttons without injecting runtime parameters", async () => {
		templates[0] = {
			...template,
			components: [
				{ type: "HEADER", format: "TEXT", text: "Welcome" },
				body,
				{ type: "FOOTER", text: "Reply to opt out" },
				{
					type: "BUTTONS",
					buttons: [
						{ type: "PHONE_NUMBER", text: "Call", phone_number: "+15550001" },
						{ type: "URL", text: "Website", url: "https://example.test/" },
					],
				},
			],
		};
		await createCampaign(await selectedDraft());
		expect(writes[0]?.metadata).toEqual(draft.metadata);
	});

	it("does not persist schedules even if a caller bypasses the GUI", async () => {
		await expect(
			createCampaign({ ...draft, sendStartAt: "2026-04-28T10:00:00.000Z" }),
		).rejects.toThrow("campaign_schedule_not_allowed");
		expect(writes).toHaveLength(0);
	});

	const imageHeader = { type: "HEADER", format: "IMAGE" };
	const link = "https://example.test/workspace-assets/ws/photo.png";
	const image = {
		type: "header",
		parameters: [
			{
				type: "image",
				image: { link },
			},
		],
	};
	const variable = {
		component: "body",
		index: 0,
		source: "contact.first_name",
	};
	const personalized = { type: "BODY", text: "Welcome {{1}}!" };
	it.each([
		undefined,
		{ workspaceId: "foreign", link },
		{ workspaceId: "ws", link: "https://example.test/other.png" },
	])("will not persist unverified or substituted images through a direct writer: %j", async (verifiedHeaderImage) => {
		templates[0] = { ...template, components: [imageHeader, body] };
		const metadata = {
			templateBinding: { ...binding, runtimeComponents: [image] },
		};
		await expect(
			createCampaign({
				...(await selectedDraft()),
				metadata,
				verifiedHeaderImage,
			}),
		).rejects.toThrow("campaign_template_components_invalid");
		expect(writes).toHaveLength(0);
	});
	it("matches the approved BODY and IMAGE definitions, not stale preview or variable columns", async () => {
		templates[0] = {
			...template,
			components: [imageHeader, personalized],
			preview: "old",
			variables: [],
		};
		const templateBinding = {
			...binding,
			variables: [variable],
			runtimeComponents: [image],
		};
		await createCampaign({
			...(await selectedDraft()),
			verifiedHeaderImage: { workspaceId: "ws", link },
			metadata: { templateBinding },
		});
		expect(writes[0]).toMatchObject({ metadata: { templateBinding } });
	});

	it.each([
		{ components: [], binding },
		{ components: [body, body], binding },
		{
			components: [
				{ ...body, buttons: [{ type: "QUICK_REPLY", text: "wrong location" }] },
			],
			binding,
		},
		{ components: [personalized], binding },
		{ components: [{ type: "BODY", text: "Hello {{name}}" }], binding },
		{
			components: [{ type: "BODY", text: "Hello {{2}}" }],
			binding: { ...binding, variables: [variable] },
		},
		{ components: [body], binding: { ...binding, variables: [variable] } },
		{
			components: [personalized],
			binding: { ...binding, variables: [{ ...variable, index: 1 }] },
		},
		{
			components: [personalized],
			binding: {
				...binding,
				variables: [{ ...variable, source: "literal", value: " " }],
			},
		},
		{ components: [imageHeader, body], binding },
		{ components: [body], binding: { ...binding, runtimeComponents: [image] } },
		{ components: [{ type: "HEADER", format: "DOCUMENT" }, body], binding },
		{
			components: [{ type: "HEADER", format: "TEXT", text: "Hi {{1}}" }, body],
			binding,
		},
		{
			components: [
				body,
				{
					type: "BUTTONS",
					buttons: [
						{ type: "URL", text: "Open", url: "https://example.test/{{1}}" },
					],
				},
			],
			binding,
		},
	])("blocks unsupported or mismatched components %j", async ({
		components,
		binding: templateBinding,
	}) => {
		templates[0] = { ...template, components };
		await expect(
			createCampaign({
				...(await selectedDraft()),
				metadata: { templateBinding },
			}),
		).rejects.toThrow("campaign_template_components_invalid");
		expect(writes).toHaveLength(0);
	});
});
