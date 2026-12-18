import { createClient } from "@supabase/supabase-js";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RepliesPage from "./page";

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	access: vi.fn(),
	client: vi.fn(),
}));
vi.mock("@/lib/request-scope", () => ({
	getRequestAuth: mocks.auth,
	getRequestOperatorAccess: mocks.access,
}));
vi.mock("@repo/database", () => ({ createAdminClient: mocks.client }));

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspace_id = id(1);
const campaignId = id(2);
const channel_id = id(3);
const contact_id = id(4);
const conversation_id = id(5);
const scope = { workspace_id, channel_id, contact_id };
const campaign = {
	id: campaignId,
	name: "Spring",
	workspace_id,
	channel_id,
	sender: { id: channel_id, workspace_id, provider: "meta_whatsapp_cloud" },
};
const message = {
	...scope,
	conversation_id,
	created_at: "2026-03-01T10:00:00Z",
};
const staff = {
	...message,
	created_at: "2026-03-01T10:30:00Z",
	status: "sent",
	provider_message_id: "private-staff",
};
const latest = {
	...message,
	id: id(9),
	created_at: "2026-03-01T11:00:00Z",
	body: "A new question",
	kind: "text",
	title: null,
	deleted: null,
	provider_message_id: "private-latest",
};
const row = () => ({
	workspace_id,
	campaign_id: campaignId,
	contact_id,
	id: id(6),
	message_id: id(7),
	response_inbound_message_id: id(8),
	response_button_id: "test_button",
	contact: {
		id: contact_id,
		workspace_id,
		name: "Test Contact",
		subscriber_status: "subscribed",
		consent_state: "opted_in",
		deleted_at: null,
	},
	outbound: {
		...message,
		id: id(7),
		provider_message_id: "private-origin",
		campaign: campaignId,
		recipient: id(6),
		created_at: "2026-03-01T09:00:00Z",
	},
	reply: {
		...message,
		id: id(8),
		kind: "button",
		title: "Interested",
		body: "private-fallback",
		quote: "private-origin",
		normalized: "private-origin",
		provider_message_id: "private-response",
		deleted: null,
		thread: {
			...scope,
			id: conversation_id,
			service_window_closes_at: "2026-03-02T12:00:00Z",
			service_window_state: "open",
			latest: [{ ...latest }],
			staff: [{ ...staff }],
			drafts: [
				{ workspace_id, conversation_id, proposed_at: "2026-03-01T10:40:00Z" },
			],
		},
	},
});
const requests: URL[] = [];
const transport = vi.fn<typeof fetch>();
const client = createClient("https://fixture.invalid", "fixture", {
	auth: {
		autoRefreshToken: false,
		persistSession: false,
		detectSessionInUrl: false,
	},
	global: { fetch: transport },
});
const show = async (
	rows: unknown = [row()],
	first: unknown = [campaign],
	page?: string,
) => {
	transport.mockImplementation(async (target, init) => {
		const url = new URL(String(target));
		requests.push(url);
		if (init?.method !== "GET") throw new Error("unexpected write");
		const data = url.pathname.endsWith("/campaigns") ? first : rows;
		return data instanceof Response ? data : Response.json(data);
	});
	mocks.client.mockReturnValue(client);
	return render(
		await RepliesPage({
			params: Promise.resolve({ campaignId }),
			searchParams: Promise.resolve({ page }),
		}),
	);
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-03-01T12:00:00Z"));
	requests.length = 0;
	mocks.auth.mockResolvedValue({ userId: id(11) });
	mocks.access.mockResolvedValue({
		status: "active",
		role: "member",
		workspace: { id: workspace_id },
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("uses verified first responses, separates later thread activity and only links the scoped Inbox thread", async () => {
	const { container } = await show();
	expect(mocks.access).toHaveBeenCalledWith(
		expect.objectContaining({ existingMembershipOnly: true }),
	);
	expect(requests.map((url) => url.pathname)).toEqual([
		"/rest/v1/campaigns",
		"/rest/v1/campaign_recipients",
	]);
	const [campaignRead, read] = requests.map((url) => url.searchParams);
	expect(campaignRead?.get("id")).toBe(`eq.${campaignId}`);
	expect(campaignRead?.get("sender.workspace_id")).toBe(`eq.${workspace_id}`);
	expect(read?.get("campaign_id")).toBe(`eq.${campaignId}`);
	for (const table of [
		"",
		"contact.",
		"outbound.",
		"reply.",
		"reply.thread.",
		"reply.thread.latest.",
		"reply.thread.staff.",
		"reply.thread.drafts.",
	]) {
		expect(read?.get(`${table}workspace_id`)).toBe(`eq.${workspace_id}`);
	}
	for (const table of [
		"outbound",
		"reply",
		"reply.thread",
		"reply.thread.latest",
		"reply.thread.staff",
	]) {
		expect(read?.get(`${table}.channel_id`)).toBe(`eq.${channel_id}`);
	}
	expect(read?.get("select")).toContain(
		"messages!campaign_recipients_response_inbound_message_id_fkey",
	);
	expect(read?.get("select")).toContain("quote:payload->context->>id");
	expect(read?.get("select")).not.toMatch(/metadata|content|\*|payload(?!->)/);
	expect(read?.get("reply.direction")).toBe("eq.inbound");
	expect(read?.get("outbound.direction")).toBe("eq.outbound");
	expect(read?.get("reply.thread.latest.direction")).toBe("eq.inbound");
	expect(read?.get("reply.thread.staff.direction")).toBe("eq.outbound");
	expect(read?.get("reply.thread.staff.created_by")).toBe("not.is.null");
	expect(read?.get("reply.thread.drafts.status")).toBe("eq.pending");
	for (const name of ["staff", "latest", "drafts"]) {
		expect(read?.get(`reply.thread.${name}.limit`)).toBe("1");
	}
	expect(screen.getByText("A new question")).toBeDefined();
	expect(container.textContent).toContain("Interested");
	expect(container.textContent).toContain("No later staff message recorded");
	expect(container.textContent).toContain("2026-03-01 10:30 UTC");
	expect(container.textContent).toContain("Pending draft");
	expect(container.textContent).toContain("2026-03-02 11:00 UTC");
	expect(container.innerHTML).not.toContain("private-");
	expect(
		screen.getByRole("link", { name: /open in inbox/i }).getAttribute("href"),
	).toBe(`/inbox?conversation=${conversation_id}&campaignReply=1`);
	expect(container.querySelector("form,textarea,button")).toBeNull();
});

it.each([
	"interactive_list",
	"interactive_flow",
	null,
	undefined,
])("withholds a routed interactive response without button proof (%s)", async (replyKind) => {
	const data = row();
	Object.assign(data.reply, { kind: "interactive", replyKind });
	const { container } = await show([data]);
	expect(screen.queryByText("Open in Inbox")).toBeNull();
	expect(screen.getByRole("alert").textContent).toContain(
		"hidden on this page: 1",
	);
	expect(container.textContent).not.toContain("Test Contact");
});

it.each([
	["interactive", "interactive_button"],
	["button", "template_button"],
	["button", null],
])("accepts a verified %s reply (%s)", async (kind, replyKind) => {
	const data = row();
	Object.assign(data.reply, { kind, replyKind });
	await show([data]);
	expect(screen.getByText("Open in Inbox")).toBeDefined();
	expect(requests[1].searchParams.get("select")).toMatch(
		/reply:messages![^(]+\([^()]*replyKind:payload->>replyKind/,
	);
});

it("denies absent membership and non-operator roles before constructing a data client", async () => {
	mocks.auth.mockResolvedValueOnce({});
	mocks.access
		.mockResolvedValueOnce({ status: "pending" })
		.mockResolvedValueOnce({
			status: "active",
			role: "billing",
			workspace: { id: workspace_id },
		});
	for (let i = 0; i < 3; i++)
		await expect(show()).rejects.toThrow(/redirect|notFound/);
	expect(mocks.client).not.toHaveBeenCalled();
});

it("withholds missing, mismatched and foreign evidence, including cross-channel and wrong-thread links", async () => {
	const rows = Array.from({ length: 10 }, row);
	rows[0].outbound.workspace_id = id(77);
	rows[1].outbound.channel_id = id(77);
	rows[2].outbound.recipient = id(77);
	rows[3].reply.quote = "different";
	rows[4].reply.conversation_id = id(77);
	rows[5].reply.thread.latest[0].contact_id = id(77);
	rows[6].reply.thread.staff[0].channel_id = id(77);
	rows[7].reply.thread.latest = [];
	rows[8].contact.workspace_id = id(77);
	rows[9].outbound.provider_message_id = "";
	const { container } = await show([...rows, { ...row(), reply: null }]);
	expect(screen.getByRole("alert").textContent).toContain("11");
	expect(container.innerHTML).not.toMatch(
		/Test Contact|A new question|inbox\?conversation/,
	);
});

it("shows the strict window cutoff, suppression, staff activity and a stale-draft warning without showing deleted text", async () => {
	const data = row();
	data.contact.consent_state = "opted_out";
	data.reply.thread.staff[0].created_at = "2026-03-01T11:30:00Z";
	Object.assign(data.reply.thread.latest[0], { deleted: "deleted" });
	vi.setSystemTime(new Date("2026-03-02T11:00:00Z"));
	const { container } = await show([data]);
	expect(container.textContent).toContain("Window expired");
	expect(container.textContent).toContain("Suppressed");
	expect(container.textContent).toContain("Staff sent after latest inbound");
	expect(container.textContent).toContain(
		"Pending draft predates latest inbound",
	);
	expect(container.textContent).not.toContain("A new question");
});

it("bounds the page, including unverifiable claims, without putting provider IDs into URLs", async () => {
	await show([...Array(25).fill(null), row()], [campaign], "2");
	const request = requests[1];
	expect(request.searchParams.get("order")).toBe(
		"responded_at.desc.nullslast,id.asc",
	);
	expect(request.searchParams.get("limit")).toBe("26");
	expect(request.searchParams.get("offset")).toBe("25");
	expect(request.searchParams.get("reply.thread.latest.order")).toBe(
		"created_at.desc,id.desc",
	);
	expect(request.href.length).toBeLessThan(4000);
	expect(request.href).not.toContain("private-");
	expect(screen.getByRole("alert").textContent).toContain("25");
	expect(screen.queryByText("Open in Inbox")).toBeNull();
	expect(screen.getByText("Next page").getAttribute("href")).toBe("?page=3");
});

it("does not read recipients when the campaign sender belongs to another workspace", async () => {
	await show(
		[row()],
		[{ ...campaign, sender: { ...campaign.sender, workspace_id: id(777) } }],
	);
	expect(requests).toHaveLength(1);
	expect(screen.getByRole("alert").textContent).toMatch(/unavailable/i);
});

it("does not mistake a failed staff attempt for an answer or ignore STOP", async () => {
	const data = row();
	data.reply.thread.latest[0].body = "STOP";
	data.reply.thread.staff = [
		{ ...staff, created_at: "2026-03-01T11:30:00Z", status: "failed" },
	];
	const { container } = await show([data]);
	expect(container.textContent).toContain("Suppressed");
	expect(container.textContent).toContain("Check staff activity");
});

it("keeps the original opt-out visible even before the consent update and never guesses a missing window", async () => {
	const data = row();
	data.response_button_id = "marketing_opt_out";
	data.reply.title = "Stop updates";
	Object.assign(data.reply.thread, {
		latest: [{ ...data.reply, thread: undefined }],
		staff: [],
		drafts: [],
		service_window_closes_at: null,
	});
	const { container } = await show([data]);
	expect(screen.getByText("Stop updates")).toBeDefined();
	expect(container.textContent).toContain("Window unknown");
	expect(container.textContent).toContain("Suppressed");
	expect(container.innerHTML).not.toMatch(
		/private-|Pending draft|Last staff message/,
	);
});

it("distinguishes no tracked responses from no replies", async () => {
	await show([]);
	expect(screen.getByText(/Other replies may be in Inbox/)).toBeDefined();
	expect(screen.queryByRole("alert")).toBeNull();
});

it("fails closed on unavailable data rather than presenting a false empty list", async () => {
	const { container } = await show(
		Response.json({ message: "private-error" }, { status: 400 }),
	);
	expect(screen.getByRole("alert").textContent).toMatch(/unavailable/i);
	expect(container.innerHTML).not.toContain("private-error");
});
