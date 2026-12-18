import {
	type Campaign,
	campaignMetadataV1Schema,
	type Template,
} from "@repo/domain";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { BroadcastComposer } from "./broadcast-composer";

const notice: Template & { selectionToken: string } = {
	selectionToken: "reviewed-notice-en",
	id: "notice-en",
	name: "notice",
	locale: "en_US",
	category: "utility",
	status: "approved",
	lastSyncedAt: "2026-01-01T10:00:00Z",
	// Derived columns are deliberately wrong. Only components are authoritative.
	variables: ["1"],
	preview: "Stale {{1}}",
	components: [{ type: "BODY", text: "Our opening hours have changed." }],
};
const offer: Template & { selectionToken: string } = {
	...notice,
	selectionToken: "reviewed-notice-fr",
	id: "notice-fr",
	locale: "fr",
	category: "marketing",
	variables: [],
	components: [
		{
			type: "HEADER",
			format: "IMAGE",
			example: { header_handle: ["approval-only"] },
		},
		{
			type: "BODY",
			text: "Bonjour {{1}}, votre code est {{2}}. Merci {{1}} !",
		},
		{ type: "FOOTER", text: "Répondez STOP pour vous désabonner." },
		{
			type: "BUTTONS",
			buttons: [
				{ type: "URL", url: "https://example.test/shop", text: "Boutique" },
				{ type: "QUICK_REPLY", text: "Rappelez-moi" },
				{ type: "QUICK_REPLY", text: "STOP" },
			],
		},
	],
};
const sender = {
	id: "sender-a",
	wabaId: "account-a",
	label: "Shop A",
	templates: [notice, offer],
};
const otherSender = {
	id: "sender-b",
	wabaId: "account-b",
	label: "Shop B",
	templates: [{ ...notice, id: "other", name: "other_shop" }],
};
const campaign: Campaign = {
	id: "draft-1",
	name: "Weekend",
	status: "draft",
	audience: "Members",
	messageTemplate: "notice",
	queuedCount: 0,
	sentCount: 0,
	deliveredCount: 0,
	failedCount: 0,
	readCount: 0,
};
const tags = [{ id: "members", label: "Members", tone: "neutral" as const }];
const image = "https://example.test/assets/cover.png";
const getButton = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(getButton(name));
const change = (name: string, value: string) =>
	fireEvent.change(screen.getByLabelText(name), { target: { value } });
const next = () => click("Continue");
const blocked = () =>
	expect(getButton("Continue").hasAttribute("disabled")).toBe(true);
const selectTemplate = (name: string) =>
	fireEvent.click(screen.getByRole("radio", { name }));
const confirmAudience = () =>
	fireEvent.click(screen.getByLabelText("I checked the audience criteria"));

function mount({
	catalog = () => Response.json({ senders: [sender, otherSender] }),
	save = () => Response.json({ campaign }, { status: 201 }),
	legacy = false,
} = {}) {
	const onCreated = vi.fn();
	const onDraftCreated = vi.fn();
	const onSavingChange = vi.fn();
	const request = vi.fn(async (url: string, init?: RequestInit) => {
		if (url === "/api/campaigns/catalog" && (init?.method ?? "GET") === "GET")
			return catalog();
		if (url === "/api/settings/assets?type=image")
			return Response.json({
				assets: [
					{
						id: "cover",
						file_name: "cover.png",
						asset_type: "image",
						content_type: "image/png",
						public_url: image,
						file_size_bytes: 1200,
					},
				],
			});
		if (url === "/api/campaigns" && init?.method === "POST") return save();
		throw new Error(`Unexpected request: ${url}`);
	});
	vi.stubGlobal("fetch", request);
	const view = render(
		<NextIntlClientProvider messages={messages} locale="en" timeZone="UTC">
			<BroadcastComposer
				tags={tags}
				templates={[{ ...notice, name: "unscoped" }]}
				onCreated={onCreated}
				onDraftCreated={legacy ? undefined : onDraftCreated}
				onSavingChange={onSavingChange}
			/>
		</NextIntlClientProvider>,
	);
	return {
		request,
		onCreated,
		onDraftCreated,
		onSavingChange,
		view,
		payload: () =>
			JSON.parse(
				String(
					request.mock.calls.find(([url]) => url === "/api/campaigns")?.[1]
						?.body,
				),
			),
	};
}

async function enterAudience() {
	await screen.findByRole("option", { name: /Shop A/ });
	change("Campaign name", " Weekend ");
	change("WhatsApp sender", "sender-a");
	fireEvent.click(screen.getByLabelText("Members"));
}

afterEach(() => vi.unstubAllGlobals());

describe("BroadcastComposer", () => {
	it("requires a sender and explicit audience, binds a static template, and only saves a draft", async () => {
		const { request, onCreated, onDraftCreated, payload } = mount();
		await screen.findByRole("option", { name: /Shop A/ });
		expect(request).toHaveBeenCalledWith(
			"/api/campaigns/catalog",
			expect.objectContaining({ cache: "no-store" }),
		);
		change("Campaign name", "Weekend");
		blocked();
		change("WhatsApp sender", "sender-a");
		expect(screen.getByText(`WABA ${sender.wabaId}`)).toBeDefined();
		blocked();
		fireEvent.click(screen.getByLabelText("Members"));
		change("Maximum recipients", "0");
		blocked();
		change("Maximum recipients", "1.5");
		blocked();
		change("Maximum recipients", "30");
		next();
		expect(screen.queryByText(/unscoped|other_shop/)).toBeNull();
		expect(
			screen
				.getByRole("link", { name: /Template Studio/ })
				.getAttribute("href"),
		).toBe("/templates/studio");
		selectTemplate("notice · en_US");
		expect(
			screen.getByRole("img", { name: "WhatsApp template preview" })
				.textContent,
		).toContain("Our opening hours have changed.");
		next();
		expect(screen.queryByLabelText(/Source for/)).toBeNull();
		next();
		expect(screen.getByText(/draft only.*opt-out/i)).toBeDefined();
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(true);
		confirmAudience();
		expect(request).toHaveBeenCalledTimes(1);
		click("Save draft");
		await waitFor(() => expect(onDraftCreated).toHaveBeenCalledWith(campaign));
		expect(onCreated).not.toHaveBeenCalled();
		expect(request.mock.calls.map(([url]) => url)).toEqual([
			"/api/campaigns/catalog",
			"/api/campaigns",
		]);
		expect(payload()).toEqual({
			name: "Weekend",
			channelId: "sender-a",
			selectionToken: notice.selectionToken,
			templateId: notice.id,
			audience: expect.stringContaining("Members"),
			audienceDefinition: {
				kind: "tags",
				tagIds: ["members"],
			},
			templateBinding: {
				templateName: "notice",
				templateId: notice.id,
				locale: "en_US",
				variables: [],
			},
			launchSafety: {
				requireDryRun: true,
				maxRecipients: 30,
				requireOptOutFooter: true,
			},
		});
	});

	it("uses the exact locale, picker, zero-based body positions and original button indices, never approval examples", async () => {
		const { request, onCreated, onDraftCreated, payload } = mount({
			legacy: true,
		});
		await enterAudience();
		next();
		change("Search templates", "code");
		expect(screen.getAllByRole("radio")).toHaveLength(1);
		change("Search templates", "");
		change("Template language", "fr");
		expect(screen.getAllByRole("radio")).toHaveLength(1);
		selectTemplate("notice · fr");
		expect(screen.queryByAltText("Template header")).toBeNull();
		next();
		blocked();
		change("Source for {{1}}", "contact.first_name");
		change("Fallback for {{1}} (optional)", "membre");
		change("Source for {{2}}", "literal");
		change("Text for {{2}}", "  WEEKEND  ");
		expect(
			screen.getByRole("img", { name: "WhatsApp template preview" })
				.textContent,
		).toContain(
			"Bonjour [First name], votre code est WEEKEND. Merci [First name] !",
		);
		change("Reply to Rappelez-moi", "positive_call_request");
		change("Reply to STOP", "marketing_opt_out");
		change("Conversation labels (optional)", "Campaign, Weekend");
		blocked();
		click("Choose image");
		fireEvent.click(await screen.findByTitle("cover.png"));
		expect(screen.getByAltText("Template header").getAttribute("src")).toBe(
			image,
		);
		next();
		confirmAudience();
		click("Save draft");
		await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
		expect(onDraftCreated).not.toHaveBeenCalled();
		expect(request.mock.calls.map(([url]) => url)).toEqual([
			"/api/campaigns/catalog",
			"/api/settings/assets?type=image",
			"/api/campaigns",
		]);
		const data = payload();
		expect(data.selectionToken).toBe(offer.selectionToken);
		expect(data.templateBinding).toEqual({
			templateId: offer.id,
			templateName: offer.name,
			locale: "fr",
			variables: [
				{
					component: "body",
					index: 0,
					source: "contact.first_name",
					fallback: "membre",
				},
				{ component: "body", index: 1, source: "literal", value: "WEEKEND" },
			],
			runtimeComponents: [
				{
					type: "header",
					parameters: [{ type: "image", image: { link: image } }],
				},
				{
					type: "button",
					sub_type: "quick_reply",
					index: 1,
					parameters: [{ type: "payload", payload: "positive_call_request" }],
				},
				{
					type: "button",
					sub_type: "quick_reply",
					index: 2,
					parameters: [{ type: "payload", payload: "marketing_opt_out" }],
				},
			],
		});
		expect(data.responseRoutes).toEqual({
			positive_call_request: {
				label: "Rappelez-moi",
				actions: [{ type: "open_conversation", queue: "sales" }],
			},
			marketing_opt_out: {
				label: "STOP",
				actions: [{ type: "record_opt_out", reason: "marketing_button" }],
			},
		});
		expect(data.launchConversationLabels).toEqual(["Campaign", "Weekend"]);
		expect(campaignMetadataV1Schema.parse(data).templateBinding).toEqual(
			data.templateBinding,
		);
	});

	it("discards abandoned audience modes and requires explicit all-contacts permission checks", async () => {
		const { payload, onDraftCreated } = mount();
		await enterAudience();
		change("Audience source", "all");
		blocked();
		fireEvent.click(screen.getByLabelText(/Include all contacts/));
		change("Audience source", "tags");
		blocked();
		expect(screen.getByLabelText("Members").getAttribute("aria-checked")).toBe(
			"false",
		);
		fireEvent.click(screen.getByLabelText("Members"));
		change("Audience source", "segment");
		blocked();
		change("Filter 1 field", "phone");
		change("Filter 1 operator", "starts_with");
		change("Filter 1 value", "%");
		blocked();
		change("Filter 1 value", "+44");
		click("Add filter");
		change("Filter 2 field", "custom_fields");
		change("Filter 2 operator", "gt");
		change("Filter 2 value", "points=");
		blocked();
		change("Filter 2 value", "points=25");
		change("Match", "or");
		next();
		selectTemplate("notice · en_US");
		next();
		next();
		expect(
			screen.getByText(
				"Phone starts with “+44” OR Custom field “points” greater than “25”",
			),
		).toBeDefined();
		expect(screen.queryByText(/Members/)).toBeNull();
		confirmAudience();
		click("Back");
		next();
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(true);
		confirmAudience();
		click("Save draft");
		await waitFor(() => expect(onDraftCreated).toHaveBeenCalledTimes(1));
		expect(payload().audienceDefinition).toEqual({
			kind: "segment",
			segment: {
				logic: "or",
				filters: [
					{ field: "phone", operator: "starts_with", value: "+44" },
					{ field: "custom_fields", operator: "gt", value: "points=25" },
				],
			},
		});
	});

	it("combines the stable tag identifier and phone filter without an editable display label", async () => {
		const { payload, onDraftCreated } = mount();
		await enterAudience();
		change("Audience source", "segment");
		change("Filter 1 field", "tags");
		change("Filter 1 value", "members");
		click("Add filter");
		change("Filter 2 field", "phone");
		change("Filter 2 operator", "starts_with");
		change("Filter 2 value", "+39");
		change("Match", "and");
		next();
		selectTemplate("notice · en_US");
		next();
		next();
		expect(
			screen.getByText("Contact tag is “Members” AND Phone starts with “+39”"),
		).toBeDefined();
		confirmAudience();
		click("Save draft");
		await waitFor(() => expect(onDraftCreated).toHaveBeenCalledOnce());
		expect(payload().audienceDefinition.segment).toEqual({
			logic: "and",
			filters: [
				{ field: "tag_ids", operator: "in", value: ["members"] },
				{ field: "phone", operator: "starts_with", value: "+39" },
			],
		});
	});
	it("keeps all contacts opt-in on each switch and sends no abandoned criteria", async () => {
		const { payload, onDraftCreated } = mount();
		await enterAudience();
		change("Audience source", "all");
		fireEvent.click(screen.getByLabelText(/Include all contacts/));
		change("Audience source", "segment");
		change("Filter 1 value", "J");
		change("Audience source", "all");
		blocked();
		fireEvent.click(screen.getByLabelText(/Include all contacts/));
		next();
		selectTemplate("notice · en_US");
		next();
		next();
		expect(
			screen.getByText("All contacts · No tag or segment filters"),
		).toBeDefined();
		confirmAudience();
		click("Save draft");
		await waitFor(() => expect(onDraftCreated).toHaveBeenCalledTimes(1));
		expect(payload().audienceDefinition).toEqual({ kind: "all" });
	});

	it("blocks malformed and unsupported components without guessing from template preview", async () => {
		const components = [
			[],
			[{ type: "BODY", text: "Hello {{name}}" }],
			[{ type: "BODY", text: "Hello {{2}}" }],
			[{ type: "BODY", text: "Hello {{1}}}" }],
			[{ type: "BODY", text: "Hello {{0}}" }],
			[
				{ type: "BODY", text: "Hello" },
				{ type: "HEADER", format: "VIDEO" },
			],
			[
				{ type: "BODY", text: "Hello" },
				{ type: "HEADER", format: "TEXT", text: "Welcome {{1}}" },
			],
			[
				{ type: "BODY", text: "Hello" },
				{
					type: "BUTTONS",
					buttons: [
						{ type: "URL", text: "Shop", url: "https://example.test/{{1}}" },
					],
				},
			],
			[
				{ type: "BODY", text: "Hello" },
				{ type: "BUTTONS", buttons: [{ type: "FLOW", text: "Survey" }] },
			],
			[{ type: "BODY", text: "Hello" }, { type: "CAROUSEL" }],
			[
				{ type: "BODY", text: "Hello" },
				{
					type: "BUTTONS",
					buttons: [
						{ type: "QUICK_REPLY", text: "Stop" },
						{ type: "QUICK_REPLY", text: "Unsubscribe" },
					],
				},
			],
		];
		const templates = components.map((parts, i) => ({
			...notice,
			id: `id-${i}`,
			name: `invalid_${i}`,
			components: parts,
		}));
		const { request } = mount({
			catalog: () => Response.json({ senders: [{ ...sender, templates }] }),
		});
		await enterAudience();
		next();
		for (const template of templates) {
			selectTemplate(`${template.name} · en_US`);
			blocked();
			expect(screen.getByRole("alert").textContent).toMatch(
				/template|button|variable|header|body/i,
			);
		}
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("clears old template bindings on sender changes; contact variables do not invent a fallback", async () => {
		const simple = {
			...offer,
			components: [{ type: "BODY", text: "Hello {{1}}." }],
		};
		const { onDraftCreated, payload } = mount({
			catalog: () =>
				Response.json({
					senders: [{ ...sender, templates: [simple] }, otherSender],
				}),
		});
		await enterAudience();
		next();
		selectTemplate("notice · fr");
		next();
		change("Source for {{1}}", "literal");
		change("Text for {{1}}", "{{bad}}");
		blocked();
		change("Text for {{1}}", "Old");
		click("Back");
		click("Back");
		change("WhatsApp sender", otherSender.id);
		next();
		blocked();
		expect(screen.queryByRole("radio", { name: "notice · fr" })).toBeNull();
		click("Back");
		change("WhatsApp sender", sender.id);
		next();
		blocked();
		selectTemplate("notice · fr");
		next();
		blocked();
		change("Source for {{1}}", "contact.name");
		change("Conversation labels (optional)", "x".repeat(81));
		blocked();
		change("Conversation labels (optional)", "");
		next();
		confirmAudience();
		click("Save draft");
		await waitFor(() => expect(onDraftCreated).toHaveBeenCalledTimes(1));
		expect(payload().templateBinding.variables).toEqual([
			{ component: "body", index: 0, source: "contact.name" },
		]);
	});

	it("recovers from catalog failure without falling back to unscoped, hidden or pending templates", async () => {
		const catalog = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({ detail: "SQL details" }, { status: 503 }),
			)
			.mockResolvedValueOnce(Response.json({ senders: [] }))
			.mockResolvedValueOnce(
				Response.json({
					senders: [
						{
							...sender,
							templates: [
								{ ...offer, status: "pending" },
								{ ...notice, workspaceHidden: true },
							],
						},
					],
				}),
			);
		mount({ catalog });
		expect((await screen.findByRole("alert")).textContent).not.toContain("SQL");
		blocked();
		click("Retry");
		await screen.findByText(/No WhatsApp senders/);
		blocked();
		click("Refresh catalog");
		await screen.findByText(/No approved templates/);
		blocked();
		expect(screen.getByRole("link", { name: /Template Studio/ })).toBeDefined();
	});

	it("disambiguates identical names and locales by ID, clearing stale choices on refresh", async () => {
		const catalog = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({
					senders: [
						{
							...sender,
							templates: [notice, { ...notice, id: "notice-copy" }],
						},
					],
				}),
			)
			.mockResolvedValueOnce(Response.json({ senders: [otherSender] }));
		const { request } = mount({ catalog });
		await enterAudience();
		next();
		selectTemplate("notice · en_US · notice-copy");
		change("Search templates", "notice-en");
		blocked();
		selectTemplate("notice · en_US · notice-en");
		click("Refresh catalog");
		await screen.findByRole("option", { name: /Shop B/ });
		blocked();
		change("WhatsApp sender", "sender-b");
		next();
		blocked();
		expect(screen.queryByRole("radio", { name: /notice/ })).toBeNull();
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("requires explicit, distinct, supported reply choices and never offers another action for STOP", async () => {
		const replies = {
			...notice,
			components: [
				{ type: "BODY", text: "Learn about our plans." },
				{
					type: "BUTTONS",
					buttons: ["More info", "Call me", "STOP"].map((text) => ({
						type: "QUICK_REPLY",
						text,
					})),
				},
			],
		};
		mount({
			catalog: () =>
				Response.json({ senders: [{ ...sender, templates: [replies] }] }),
		});
		await enterAudience();
		next();
		selectTemplate("notice · en_US");
		next();
		blocked();
		expect(
			[
				...screen.getByLabelText<HTMLSelectElement>("Reply to STOP").options,
			].map((o) => o.value),
		).toEqual(["", "marketing_opt_out"]);
		expect(
			[
				...screen.getByLabelText<HTMLSelectElement>("Reply to More info")
					.options,
			].map((o) => o.value),
		).not.toContain("marketing_opt_out");
		change("Reply to STOP", "marketing_opt_out");
		change("Reply to More info", "just_curious");
		change("Reply to Call me", "just_curious");
		blocked();
		expect(screen.getByText(/distinct reply route/)).toBeDefined();
		change("Reply to Call me", "positive_call_request");
		next();
		expect(screen.getByText(/Record marketing opt-out/)).toBeDefined();
	});

	it("does not repeat a save on keyboard input or hand off a scheduled receipt", async () => {
		let finish!: (response: Response) => void;
		const save = vi.fn().mockReturnValue(
			new Promise<Response>((resolve) => {
				finish = resolve;
			}),
		);
		const { onDraftCreated, onCreated, onSavingChange } = mount({ save });
		const user = userEvent.setup();
		await enterAudience();
		getButton("Continue").focus();
		await user.keyboard("{Enter}");
		expect(document.activeElement).toBe(
			screen.getByRole("heading", { name: "Choose an approved template" }),
		);
		selectTemplate("notice · en_US");
		next();
		next();
		confirmAudience();
		getButton("Save draft").focus();
		await user.keyboard("{Enter}{Enter}");
		expect(getButton("Saving…").hasAttribute("disabled")).toBe(true);
		expect(save).toHaveBeenCalledTimes(1);
		expect(onSavingChange.mock.calls).toEqual([[true]]);
		finish(
			Response.json(
				{ campaign: { ...campaign, sendStartAt: "2027-01-02T10:00:00Z" } },
				{ status: 201 },
			),
		);
		await screen.findByText(/could not confirm/i);
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(true);
		expect(onSavingChange.mock.calls).toEqual([[true], [false]]);
		expect(onCreated).not.toHaveBeenCalled();
		expect(onDraftCreated).not.toHaveBeenCalled();
	});

	it("shows a safe server rejection and does not report success for a partial receipt", async () => {
		const save = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json(
					{ error: "validation_error", detail: "internal SQL" },
					{ status: 400 },
				),
			)
			.mockResolvedValueOnce(
				Response.json({ campaign: { id: "unknown" } }, { status: 201 }),
			);
		const { onDraftCreated, onCreated } = mount({ save });
		const user = userEvent.setup();
		await enterAudience();
		next();
		selectTemplate("notice · en_US");
		next();
		next();
		confirmAudience();
		await user.click(getButton("Save draft"));
		expect((await screen.findByRole("alert")).textContent).not.toContain("SQL");
		await user.click(getButton("Save draft"));
		await screen.findByText(/could not confirm/i);
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(true);
		await user.click(getButton("I checked the list · allow retry"));
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(true);
		confirmAudience();
		expect(getButton("Save draft").hasAttribute("disabled")).toBe(false);
		expect(save).toHaveBeenCalledTimes(2);
		expect(onCreated).not.toHaveBeenCalled();
		expect(onDraftCreated).not.toHaveBeenCalled();
	});
});
