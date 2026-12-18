import type { Campaign, WorkspaceMemberRole } from "@repo/domain";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignsWorkspace } from "./campaigns-workspace";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/hooks/use-publish-margaret-context", () => ({
	usePublishMargaretContext: vi.fn(),
}));
vi.mock("./broadcast-composer", () => ({
	BroadcastComposer: ({
		onDraftCreated,
		onSavingChange,
	}: {
		onSavingChange?: (saving: boolean) => void;
		onDraftCreated: (campaign: Campaign) => void;
	}) => (
		<>
			<button type="button" onClick={() => onSavingChange?.(true)}>
				Begin saving
			</button>
			<button type="button" onClick={() => onSavingChange?.(false)}>
				Finish saving
			</button>
			<button type="button" onClick={() => onDraftCreated(draft)}>
				Save draft
			</button>
		</>
	),
}));

const draft: Campaign = {
	id: "draft-1",
	name: "Spring update",
	audience: "VIP contacts",
	status: "draft",
	messageTemplate: "spring_notice",
	queuedCount: 0,
	sentCount: 0,
	deliveredCount: 0,
	readCount: 0,
	failedCount: 0,
	metadata: {
		audienceDefinition: { kind: "tags", tagIds: ["vip"] },
		templateBinding: {
			templateId: "template-1",
			templateName: "spring_notice",
			locale: "en",
			variables: [],
		},
		launchSafety: { maxRecipients: 2, requireDryRun: true },
		launchConversationLabels: ["Spring leads"],
	},
};
const materialization = {
	materializedCount: 2,
	skippedOptOutCount: 3,
	invalidCount: 0,
	duplicateCount: 1,
	materializedAt: "2026-01-01T00:00:00.000Z",
};
const staged: Campaign = {
	...draft,
	queuedCount: 2,
	metadata: { ...draft.metadata, materialization },
};
const preview = {
	eligibleCount: 2,
	suppressedCount: 3,
	invalidCount: 0,
	duplicateCount: 1,
	queuedRecipientCount: 2,
	reviewToken: "b".repeat(64),
	sampleRecipients: ["Alex", "Sam"].map((name, i) => ({
		contactId: `sample-${i}`,
		name,
		phoneE164: ["+1202", "555", `010${i}`].join(""),
		locale: "en",
		consentState: "opted_in",
		subscriberStatus: "subscribed",
		templateName: "spring_notice",
		templateLocale: "en",
		templateComponents: [],
		renderedBody: `Hello ${name}, here is your update.`,
	})),
};
const fetchMock = vi.fn<typeof fetch>();
const workspace = (
	initialCampaigns: Campaign[],
	role: WorkspaceMemberRole = "admin",
) => (
	<CampaignsWorkspace
		initialCampaigns={initialCampaigns}
		currentRole={role}
		tags={[]}
		templates={[]}
	/>
);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const open = () => fireEvent.click(button(/Spring update/));
const confirmation = () => screen.queryByLabelText(/type LAUNCH/i);
const launchButton = () =>
	screen.queryByRole("button", { name: /launch for/i });
const showPreview = async (result = preview) => {
	fetchMock.mockResolvedValueOnce(Response.json({ preview: result }));
	fireEvent.click(button(/preview recipients/i));
	await screen.findByText(/Hello Alex/);
};

beforeEach(() => {
	refresh.mockClear();
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("campaign navigation", () => {
	it("does not replace a second composer with a late first save", () => {
		render(workspace([]));
		fireEvent.click(button("New campaign draft"));
		fireEvent.click(button("Begin saving"));
		expect(button("Hide composer").hasAttribute("disabled")).toBe(true);
		fireEvent.click(button("Hide composer"));
		expect(button("Save draft")).toBeDefined();
		fireEvent.click(button("Finish saving"));
		expect(button("Hide composer").hasAttribute("disabled")).toBe(false);
	});
	it("pages all 504 campaigns, searches beyond the page and retains the view on keyboard open and close", async () => {
		const user = userEvent.setup();
		const campaigns = Array.from({ length: 504 }, (_, i) => ({
			...draft,
			id: `row-${i}`,
			name: `Notice ${i + 1}`,
		}));
		render(workspace(campaigns));
		expect(
			screen.getByRole("link", { name: "Performance" }).getAttribute("href"),
		).toBe("/campaigns/performance");
		expect(
			screen.getByRole("link", { name: "Compare" }).getAttribute("href"),
		).toBe("/campaigns/compare");
		expect(screen.getAllByRole("button", { name: /Notice \d/ })).toHaveLength(
			20,
		);
		expect(screen.queryByRole("dialog")).toBeNull();
		await user.click(button("Next page"));
		expect(button(/Notice 21/)).toBeDefined();
		await user.selectOptions(
			screen.getByRole("combobox", { name: "Campaign page" }),
			"26",
		);
		expect(button(/Notice 504/)).toBeDefined();
		expect(button("Next page").hasAttribute("disabled")).toBe(true);
		await user.click(screen.getByRole("tab", { name: "Draft" }));
		const search = screen.getByRole("searchbox");
		await user.type(search, "Notice 503");
		const row = button(/Notice 503/);
		row.focus();
		await user.keyboard("{Enter}");
		expect(screen.getByRole("dialog", { name: "Notice 503" })).toBeDefined();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(document.activeElement).toBe(row));
		expect((search as HTMLInputElement).value).toBe("Notice 503");
		expect(
			screen.getByRole("tab", { name: "Draft", selected: true }),
		).toBeDefined();
		expect(row.getAttribute("aria-current")).toBe("true");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("opens a saved draft in review even outside the filter and never auto-stages", () => {
		render(workspace([]));
		fireEvent.click(screen.getByRole("tab", { name: "Running" }));
		fireEvent.click(button("New campaign draft"));
		fireEvent.click(button("Save draft"));
		expect(screen.getByRole("dialog", { name: draft.name })).toBeDefined();
		expect(button("Stage recipients")).toBeDefined();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(refresh).toHaveBeenCalled();
	});
});

describe("staged review", () => {
	it.each([
		"static",
		"image only",
		"unbound route",
	])("keeps %s drafts without a working opt-out read-only", (layout) => {
		render(
			workspace([
				{
					...draft,
					metadata: {
						...draft.metadata,
						launchSafety: { requireOptOutFooter: true },
						templateBinding: {
							templateId: "template-1",
							templateName: "spring_notice",
							locale: "en",
							variables: [],
							runtimeComponents:
								layout === "image only"
									? [
											{
												type: "header",
												parameters: [
													{
														type: "image",
														image: { link: "https://example.test/a.jpg" },
													},
												],
											},
										]
									: [],
						},
						responseRoutes:
							layout === "unbound route"
								? {
										marketing_opt_out: {
											label: "STOP",
											actions: [{ type: "record_opt_out" }],
										},
									}
								: undefined,
					},
				},
			]),
		);
		open();
		expect(
			screen.queryByRole("button", { name: /stage recipients/i }),
		).toBeNull();
		expect(screen.getByRole("alert").textContent).toMatch(
			/draft only.*opt-out/i,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it("allows explicit staging with an indexed, localized opt-out and immutable tag filter", () => {
		render(
			workspace([
				{
					...draft,
					metadata: {
						...draft.metadata,
						launchSafety: { requireOptOutFooter: true },
						audienceDefinition: {
							kind: "segment",
							segment: {
								logic: "and",
								filters: [{ field: "tag_ids", operator: "in", value: ["vip"] }],
							},
						},
						templateBinding: {
							templateId: "template-1",
							templateName: "spring_notice",
							locale: "en",
							variables: [],
							runtimeComponents: [
								{
									type: "button",
									sub_type: "quick_reply",
									index: 1,
									parameters: [
										{ type: "payload", payload: "marketing_opt_out" },
									],
								},
							],
						},
						responseRoutes: {
							marketing_opt_out: {
								label: "Stop promozioni",
								actions: [{ type: "record_opt_out" }],
							},
						},
					},
				},
			]),
		);
		open();
		expect(button(/stage recipients/i).hasAttribute("disabled")).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it("explains why an empty frozen source cannot be staged again", () => {
		const receipt = {
			...materialization,
			materializedCount: 0,
			sourceCount: 13,
			skippedMissingOptInCount: 7,
			skippedDeletedCount: 2,
			duplicatePhoneCount: 1,
		};
		render(
			workspace([
				{ ...draft, metadata: { ...draft.metadata, materialization: receipt } },
			]),
		);
		open();
		expect(screen.getByText(/13 source contacts/)).toBeDefined();
		expect(screen.getByText(/7 without verified permission/)).toBeDefined();
		expect(screen.getByText(/2 deleted or pending deletion/)).toBeDefined();
		expect(
			screen.queryByRole("button", { name: "Stage recipients" }),
		).toBeNull();
		expect(launchButton()).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it("shows duplicate phones, not previously staged rows, as duplicates", async () => {
		render(workspace([staged]));
		open();
		fetchMock.mockResolvedValueOnce(
			Response.json({
				preview: {
					...preview,
					duplicateCount: 3,
					duplicatePhoneCount: 1,
					stagedCount: 2,
				},
			}),
		);
		fireEvent.click(button(/preview recipients/i));
		await screen.findByText(/Hello Alex/);
		expect(screen.getByText(/^1 duplicate phone/)).toBeDefined();
		expect(screen.queryByText(/^3 duplicate/)).toBeNull();
	});
	it("separates staging, actual queue refresh, fresh preview, typed confirmation and monitoring", async () => {
		const user = userEvent.setup();
		const view = render(workspace([draft]));
		await user.click(screen.getByRole("tab", { name: "Draft" }));
		open();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: /start|launch/i })).toBeNull();
		fetchMock.mockResolvedValueOnce(Response.json({ materialization }));
		await user.click(button("Stage recipients"));
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			"/api/campaigns/draft-1/materialize",
			expect.objectContaining({ method: "POST" }),
		);
		expect(refresh).toHaveBeenCalled();
		expect(confirmation()).toBeNull();
		view.rerender(workspace([staged]));
		expect(
			screen.queryByRole("button", { name: "Stage recipients" }),
		).toBeNull();
		expect(screen.getByText(/Spring leads/)).toBeDefined();
		await showPreview();
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/campaigns/draft-1/preview?sampleLimit=5",
			expect.objectContaining({ method: "POST" }),
		);
		expect(screen.getByText(/Hello Sam/)).toBeDefined();
		expect(screen.getByText(/3 suppressed/i)).toBeDefined();
		expect(screen.getByText(/^1 duplicate/i)).toBeDefined();
		expect(screen.queryByText(preview.reviewToken)).toBeNull();
		expect(
			screen.queryByText(
				new RegExp(preview.sampleRecipients[0].phoneE164.slice(1)),
			),
		).toBeNull();
		expect(screen.getByText(/•••• 0100/)).toBeDefined();
		const word = screen.getByLabelText(/type LAUNCH/i);
		const count = screen.getByLabelText(/enter recipient count/i);
		await user.type(word, "launch");
		await user.type(count, "2");
		expect(launchButton()?.hasAttribute("disabled")).toBe(true);
		await user.clear(word);
		await user.type(word, "LAUNCH");
		await user.type(count, "0");
		expect(launchButton()?.hasAttribute("disabled")).toBe(true);
		await user.clear(count);
		await user.type(count, "2{Enter}");
		expect(fetchMock).toHaveBeenCalledTimes(2);
		fetchMock.mockResolvedValueOnce(
			Response.json({ campaign: { ...staged, status: "running" } }),
		);
		await user.click(button("Launch for 2 recipients"));
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/campaigns/draft-1/launch",
			expect.objectContaining({ method: "POST" }),
		);
		expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
			confirm: "LAUNCH",
			acknowledgedRecipientCount: 2,
			reviewToken: preview.reviewToken,
		});
		const inspector = within(screen.getByRole("dialog", { name: staged.name }));
		expect(
			inspector.getByRole("tab", { name: "Monitor", selected: true }),
		).toBeDefined();
		expect(inspector.getByText(/not proof of delivery/i)).toBeDefined();
		expect(launchButton()).toBeNull();
	});

	it("lets a settings member inspect the preview but not confirm or launch", async () => {
		render(workspace([staged], "member"));
		open();
		await showPreview();
		expect(screen.getByText(/owner or admin/i)).toBeDefined();
		expect(confirmation()).toBeNull();
		expect(launchButton()).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("discards review on close, refresh, a same-id replacement or a lost role", async () => {
		const view = render(workspace([staged]));
		open();
		await showPreview();
		fireEvent.change(screen.getByLabelText(/type LAUNCH/i), {
			target: { value: "LAUNCH" },
		});
		fireEvent.click(button("Close"));
		open();
		expect(confirmation()).toBeNull();
		await showPreview();
		expect((confirmation() as HTMLInputElement).value).toBe("");
		fireEvent.click(button("Refresh campaign"));
		expect(confirmation()).toBeNull();
		await showPreview();
		view.rerender(workspace([{ ...staged, name: "Updated" }]));
		expect(confirmation()).toBeNull();
		await showPreview();
		view.rerender(workspace([staged], "user"));
		expect(confirmation()).toBeNull();
		expect(launchButton()).toBeNull();
	});

	it("does not resurrect a late preview after opening a different campaign", async () => {
		let resolve!: (response: Response) => void;
		fetchMock.mockReturnValueOnce(
			new Promise<Response>((done) => {
				resolve = done;
			}),
		);
		render(
			workspace([staged, { ...staged, id: "second", name: "Second draft" }]),
		);
		open();
		fireEvent.click(button(/preview recipients/i));
		fireEvent.click(button("Close"));
		fireEvent.click(button(/Second draft/));
		await act(async () => resolve(Response.json({ preview })));
		expect(confirmation()).toBeNull();
		expect(screen.queryByText(/Hello Alex/)).toBeNull();
	});

	it.each([
		["unknown queue", { ...staged, queuedCount: undefined }],
		["mismatched stage", { ...staged, queuedCount: 1 }],
		[
			"ambiguous all contacts",
			{
				...draft,
				metadata: {
					...draft.metadata,
					audienceDefinition: { kind: "all", tagIds: ["vip"] },
				},
			},
		],
		[
			"empty source",
			{
				...draft,
				metadata: {
					...draft.metadata,
					audienceDefinition: { kind: "tags", tagIds: [] },
				},
			},
		],
		[
			"custom batch",
			{ ...staged, metadata: { ...staged.metadata, batchKey: "custom" } },
		],
		[
			"unverified source",
			{
				...staged,
				metadata: { ...staged.metadata, audienceDefinition: undefined },
			},
		],
		["unstarted custom source", { ...draft, isCustomBatch: true }],
		[
			"legacy label-only tag",
			{
				...draft,
				metadata: {
					...draft.metadata,
					audienceDefinition: { kind: "tags", tagLabels: ["VIP"] },
				},
			},
		],
		[
			"legacy segment tag",
			{
				...draft,
				metadata: {
					...draft.metadata,
					audienceDefinition: {
						kind: "segment",
						segment: {
							logic: "or",
							filters: [{ field: "tags", operator: "in", value: ["VIP"] }],
						},
					},
				},
			},
		],
		["staged custom source", { ...staged, isCustomBatch: true }],
		["queued without stage", { ...draft, queuedCount: 2 }],
		[
			"missing template",
			{ ...draft, metadata: { ...draft.metadata, templateBinding: undefined } },
		],
		[
			"scheduled draft",
			{ ...staged, sendStartAt: materialization.materializedAt },
		],
	] as const)("keeps %s read-only", (_reason, campaign) => {
		render(workspace([campaign as Campaign]));
		open();
		expect(
			screen.queryByRole("button", {
				name: /stage recipients|preview recipients|launch for/i,
			}),
		).toBeNull();
		expect(screen.getByRole("alert")).toBeDefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		["blank token", { reviewToken: " " }],
		["malformed token", { reviewToken: "invalid" }],
		["non-hex token", { reviewToken: "z".repeat(64) }],
		[
			"blocked subscriber",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], subscriberStatus: "blocked" },
				],
			},
		],
		[
			"unknown subscriber",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], subscriberStatus: null },
				],
			},
		],
		["absent token", { reviewToken: undefined }],
		[
			"duplicate samples",
			{
				sampleRecipients: [
					preview.sampleRecipients[0],
					preview.sampleRecipients[0],
				],
			},
		],
		[
			"wrong sample locale",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], templateLocale: "fr" },
				],
			},
		],
		["count drift", { queuedRecipientCount: 1 }],
		["actual stage drift", { stagedCount: 1 }],
		["eligibility drift", { eligibleCount: 3 }],
		[
			"invalid phone",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], phoneE164: "invalid" },
				],
			},
		],
		[
			"unsubscribed sample",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], subscriberStatus: "unsubscribed" },
				],
			},
		],
		["empty queue", { queuedRecipientCount: 0 }],
		["invalid recipient", { invalidCount: 1 }],
		["invalid number", { queuedRecipientCount: 1.5 }],
		["missing safety count", { suppressedCount: undefined }],
		["empty sample", { sampleRecipients: [] }],
		[
			"bad render",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], renderedBody: "Hi {{1}}" },
				],
			},
		],
		[
			"unconfirmed consent",
			{
				sampleRecipients: [
					{ ...preview.sampleRecipients[0], consentState: "unknown" },
				],
			},
		],
	])("rejects %s even after an earlier successful preview", async (_reason, override) => {
		render(workspace([staged]));
		open();
		await showPreview();
		expect(confirmation()).not.toBeNull();
		fetchMock.mockResolvedValueOnce(
			Response.json({ preview: { ...preview, ...override } }),
		);
		fireEvent.click(button(/preview recipients/i));
		expect(confirmation()).toBeNull();
		await screen.findByRole("alert");
		expect(launchButton()).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("blocks a matching token when the persisted limit is exceeded", async () => {
		render(
			workspace([
				{
					...staged,
					metadata: {
						...staged.metadata,
						launchSafety: { maxRecipients: 1, requireSafetyPreflight: true },
					},
				},
			]),
		);
		open();
		await showPreview();
		expect(screen.getByText(/matching safety audit/i)).toBeDefined();
		expect(screen.getByText(/exceeds this draft/i)).toBeDefined();
		expect(confirmation()).toBeNull();
		expect(launchButton()).toBeNull();
	});

	it("requires a fresh queue after a malformed stage receipt and never infers it from inserts", async () => {
		const view = render(workspace([draft], "user"));
		open();
		fetchMock.mockResolvedValueOnce(
			Response.json({ materialization: { materializedCount: 2 } }),
		);
		fireEvent.click(button("Stage recipients"));
		await screen.findByText(/staging could not be confirmed/i);
		expect(refresh).toHaveBeenCalled();
		expect(button("Stage recipients").hasAttribute("disabled")).toBe(true);
		expect(
			screen.queryByRole("button", { name: /preview recipients/i }),
		).toBeNull();
		view.rerender(workspace([staged], "user"));
		expect(button("Preview recipients")).toBeDefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not trust an earlier receipt if the old campaign object reappears after a different snapshot", async () => {
		const view = render(workspace([staged]));
		open();
		await showPreview();
		view.rerender(workspace([{ ...staged, name: "A new snapshot" }]));
		view.rerender(workspace([staged]));
		expect(confirmation()).toBeNull();
		expect(screen.queryByText(/Hello Alex/)).toBeNull();
	});

	it("keeps settings reachable, discards the preview before edits and refreshes after saving", async () => {
		const user = userEvent.setup();
		render(workspace([staged]));
		open();
		await showPreview();
		await user.click(screen.getByRole("tab", { name: "Settings" }));
		expect(confirmation()).toBeNull();
		expect(screen.getByText("Button reply automation")).toBeDefined();
		expect(screen.getByText("Responder automation")).toBeDefined();
		await user.type(
			screen.getByLabelText("Auto-archive unreplied conversations"),
			"24",
		);
		fetchMock.mockResolvedValueOnce(
			Response.json({ campaign: { ...staged, autoArchiveAfterHours: 24 } }),
		);
		await user.click(screen.getAllByRole("button", { name: "Save" })[0]);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/campaigns/draft-1",
			expect.objectContaining({
				method: "PATCH",
				body: JSON.stringify({ autoArchiveAfterHours: 24 }),
			}),
		);
		expect(refresh).toHaveBeenCalled();
		await user.click(screen.getByRole("tab", { name: "Review" }));
		expect(confirmation()).toBeNull();
	});

	it("syncs auto-archive hours when the server refreshes the same campaign", async () => {
		const user = userEvent.setup();
		const view = render(workspace([{ ...staged, autoArchiveAfterHours: 24 }]));
		open();
		await user.click(screen.getByRole("tab", { name: "Settings" }));
		const input = screen.getByLabelText<HTMLInputElement>(
			"Auto-archive unreplied conversations",
		);
		expect(input.value).toBe("24");
		view.rerender(workspace([{ ...staged, autoArchiveAfterHours: 48 }]));
		expect(input.value).toBe("48");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("does not offer release if the server revoked access", async () => {
		render(workspace([staged], "owner"));
		open();
		fetchMock.mockResolvedValueOnce(
			Response.json({ detail: "sensitive failure" }, { status: 403 }),
		);
		fireEvent.click(button("Preview recipients"));
		await screen.findByText(/Access denied/);
		expect(screen.queryByText(/sensitive failure/i)).toBeNull();
		expect(launchButton()).toBeNull();
		expect(refresh).toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("shows a retryable preview error without echoing internal details", async () => {
		render(workspace([staged]));
		open();
		fetchMock.mockResolvedValueOnce(
			Response.json({ detail: "sensitive failure" }, { status: 500 }),
		);
		fireEvent.click(button(/preview recipients/i));
		await screen.findByRole("alert");
		expect(screen.queryByText(/sensitive failure/i)).toBeNull();
		expect(refresh).toHaveBeenCalled();
		await waitFor(() =>
			expect(button(/preview recipients/i).hasAttribute("disabled")).toBe(
				false,
			),
		);
		await showPreview();
		expect(confirmation()).not.toBeNull();
	});

	it("drops every confirmation on launch conflict and refreshes instead of retrying automatically", async () => {
		render(workspace([staged]));
		open();
		await showPreview();
		fireEvent.change(screen.getByLabelText(/type LAUNCH/i), {
			target: { value: "LAUNCH" },
		});
		fireEvent.change(screen.getByLabelText(/enter recipient count/i), {
			target: { value: "2" },
		});
		fetchMock.mockResolvedValueOnce(
			Response.json({ error: "review_mismatch" }, { status: 409 }),
		);
		fireEvent.click(button(/launch for/i));
		await screen.findByRole("alert");
		expect(confirmation()).toBeNull();
		expect(launchButton()).toBeNull();
		expect(refresh).toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
