import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const admin = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => vi.fn());
const preload = vi.hoisted(() => vi.fn());
vi.mock("@repo/database", () => ({ createAdminClient: admin }));
vi.mock("@/lib/request-scope", () => ({
	getRequestAuth: auth,
	getRequestOperatorAccess: access,
	preloadAppShellForPage: preload,
}));

const workspaceId = "10000000-0000-4000-8000-000000000001";
const campaignId = "20000000-0000-4000-8000-000000000001";
const otherWorkspace = "10000000-0000-4000-8000-000000000002";
const checkedAt = "2026-10-12T10:20:00.000Z";
const fetchDB = vi.fn<typeof fetch>();
const client = createClient("https://fixture.invalid", "fixture", {
	auth: { autoRefreshToken: false, persistSession: false },
	global: { fetch: fetchDB },
});

const request = (id = campaignId) =>
	GET(
		new Request(
			`http://localhost/api/campaigns/${id}/health?workspaceId=${otherWorkspace}`,
		),
		{ params: Promise.resolve({ campaignId: id }) },
	);

const count = (value: number) => [{ count: value }];
const row = () => ({
	id: campaignId,
	status: "running",
	total: count(1208),
	queued: count(1201),
	queuedLinked: count(0),
	accepted: count(3),
	acceptedLinked: count(2),
	linked: count(4),
	providerIds: count(2),
	delivered: count(1),
	read: count(1),
	failed: count(2),
	failedWithProviderId: count(1),
	skippedOptOut: count(1),
	jobs: {
		campaign_pending: count(0),
		campaign_running: count(0),
		campaign_rate_limited: count(0),
		message_pending: count(0),
		message_running: count(0),
		message_rate_limited: count(0),
		stale: count(0),
	},
});

describe("GET /api/campaigns/[campaignId]/health", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(checkedAt);
		auth.mockReset().mockResolvedValue({ userId: "fixture-member" });
		access.mockReset().mockResolvedValue({
			status: "active",
			role: "member",
			workspace: { id: workspaceId },
		});
		preload.mockReset();
		fetchDB.mockReset();
		admin.mockReset().mockReturnValue(client);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		["unauthenticated", 401],
		["forbidden", 403],
	] as const)("refuses %s before admin access", async (reason, status) => {
		if (reason === "unauthenticated") auth.mockResolvedValue({ userId: null });
		else access.mockResolvedValue({ status: "forbidden" });
		const response = await request();
		expect(response.status).toBe(status);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(admin).not.toHaveBeenCalled();
	});

	it("does not provision an invited operator on a health read", async () => {
		access.mockImplementation(async ({ existingMembershipOnly }) =>
			existingMembershipOnly
				? { status: "pending" }
				: {
						status: "active",
						role: "member",
						workspace: { id: workspaceId },
					},
		);
		const response = await request();
		expect(response.status).toBe(403);
		expect(access).toHaveBeenCalledWith(
			expect.objectContaining({ existingMembershipOnly: true }),
		);
		expect(preload).not.toHaveBeenCalled();
		expect(admin).not.toHaveBeenCalled();
		expect(fetchDB).not.toHaveBeenCalled();
	});

	it("rejects malformed campaign IDs before querying", async () => {
		expect((await request("not-a-uuid")).status).toBe(400);
		expect(admin).not.toHaveBeenCalled();
	});

	it("does not reveal a campaign outside the authorized workspace", async () => {
		fetchDB.mockResolvedValue(Response.json([]));
		const response = await request();
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "campaign_not_found" });
		expect(fetchDB).toHaveBeenCalledTimes(1);
	});

	it("uses one bounded, aggregate-only SDK request scoped through both relationships", async () => {
		fetchDB.mockResolvedValue(
			Response.json([{ ...row(), privateNote: "hidden-fixture" }]),
		);
		const response = await request();
		expect(response.status).toBe(200);
		expect(preload).not.toHaveBeenCalled();
		expect(await response.text()).not.toContain("hidden-fixture");
		expect(fetchDB).toHaveBeenCalledTimes(1);
		const [input, init] = fetchDB.mock.calls[0];
		const url = new URL(String(input));
		const params = url.searchParams;
		const select = params.get("select");
		expect(init?.method).toBe("GET");
		expect(url.pathname).toBe("/rest/v1/campaigns");
		expect(url.href.length).toBeLessThan(6000);
		expect(url.href).not.toContain(otherWorkspace);
		expect(params.get("id")).toBe(`eq.${campaignId}`);
		expect(params.get("workspace_id")).toBe(`eq.${workspaceId}`);
		expect(params.get("limit")).toBe("1");
		expect(select).not.toMatch(
			/\*|body|contact_id|error_message|payload|provider_message_id/,
		);
		for (const key of Object.keys(row()).filter(
			(name) => !["id", "status", "jobs"].includes(name),
		)) {
			expect(params.get(`${key}.workspace_id`)).toBe(`eq.${workspaceId}`);
			expect(select).toContain(`${key}:campaign_recipients(count`);
		}
		for (const key of [
			"linked",
			"queuedLinked",
			"acceptedLinked",
			"providerIds",
			"failedWithProviderId",
		]) {
			expect(select).toContain(
				`${key}:campaign_recipients(count,msg:messages!campaign_recipients_message_id_fkey!inner())`,
			);
			expect(params.get(`${key}.msg.workspace_id`)).toBe(`eq.${workspaceId}`);
			expect(params.get(`${key}.msg.direction`)).toBe("eq.outbound");
			expect(params.get(`${key}.msg.provider_message_id`)).toBe(
				key === "providerIds" || key === "failedWithProviderId"
					? "match.\\S"
					: null,
			);
		}
		expect(params.get("queuedLinked.status")).toBe("eq.queued");
		expect(params.get("acceptedLinked.status")).toBe("eq.accepted");
		expect(params.get("delivered.status")).toBe("in.(delivered,read)");
		expect(select).toContain("jobs:workspaces!campaigns_workspace_id_fkey(");
		expect(params.get("jobs.id")).toBe(`eq.${workspaceId}`);
		for (const type of ["campaign", "message"]) {
			for (const status of ["pending", "running", "rate_limited"]) {
				const key = `${type}_${status}`;
				expect(select).toContain(`${key}:outbox_jobs(count)`);
				expect(params.get(`jobs.${key}.job_type`)).toBe(`eq.${type}.dispatch`);
				expect(params.get(`jobs.${key}.status`)).toBe(`eq.${status}`);
				expect(params.get(`jobs.${key}.payload->>campaignId`)).toBe(
					`eq.${campaignId}`,
				);
			}
		}
		expect(params.get("jobs.stale.payload->>campaignId")).toBe(
			`eq.${campaignId}`,
		);
		expect(params.get("jobs.stale.or")).toContain(
			`lease_expires_at.lt.${checkedAt}`,
		);
		expect(params.get("jobs.stale.or")).toContain("retry_after.lt.");
	});

	it("flags both accepted recipients whose foreign and inbound message refs fail the scoped outbound join even with a pending job", async () => {
		fetchDB.mockResolvedValue(
			Response.json([
				{
					...row(),
					total: count(2),
					queued: count(0),
					accepted: count(2),
					acceptedLinked: count(0),
					linked: count(0),
					providerIds: count(0),
					delivered: count(0),
					read: count(0),
					failed: count(0),
					failedWithProviderId: count(0),
					skippedOptOut: count(0),
					jobs: { ...row().jobs, message_pending: count(1) },
				},
			]),
		);
		const { health } = await (await request()).json();
		expect(health).toMatchObject({
			state: "attention",
			attention: ["unlinkedAccepted"],
			recipients: {
				accepted: 2,
				acceptedUnlinked: 2,
				linked: 0,
				missingProviderIds: 2,
			},
		});
	});

	it("subtracts only valid outbound links for queued and accepted recipients, even without provider IDs", async () => {
		fetchDB.mockResolvedValue(
			Response.json([{ ...row(), queuedLinked: count(5), linked: count(9) }]),
		);
		const { health } = await (await request()).json();
		expect(health.recipients).toMatchObject({
			queuedUnlinked: 1196,
			acceptedUnlinked: 1,
			providerIds: 2,
		});
	});

	it("separates stale, running and rate-limited dispatch jobs on partial drafts", async () => {
		const draft = row();
		draft.status = "draft";
		draft.jobs.campaign_running = count(1);
		draft.jobs.message_rate_limited = count(50);
		draft.jobs.message_pending = count(1200);
		draft.jobs.stale = count(1);
		fetchDB.mockResolvedValue(Response.json([draft]));
		const { health } = await (await request()).json();
		expect(health.jobs).toEqual({
			campaign: { pending: 0, running: 1, rate_limited: 0 },
			message: { pending: 1200, running: 0, rate_limited: 50 },
			stale: 1,
		});
		expect(health.attention).toEqual(
			expect.arrayContaining(["partialDraft", "staleJobs"]),
		);
	});

	it.each([
		["unavailable query", { message: "internal-fixture" }, 400],
		["missing aggregate", [{ ...row(), acceptedLinked: [] }], 200],
		[
			"more accepted links than accepted",
			[{ ...row(), acceptedLinked: count(4) }],
			200,
		],
		[
			"more queued links than all links",
			[{ ...row(), queuedLinked: count(10) }],
			200,
		],
		["invalid count", [{ ...row(), queued: count(-1) }], 200],
		["contradictory counts", [{ ...row(), providerIds: count(100) }], 200],
		["incomplete jobs", [{ ...row(), jobs: {} }], 200],
		["wrong campaign", [{ ...row(), id: otherWorkspace }], 200],
	] as const)("fails closed on %s", async (_case, data, status) => {
		fetchDB.mockResolvedValue(Response.json(data, { status }));
		const response = await request();
		expect(response.status).toBe(503);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toEqual({
			error: "campaign_health_unavailable",
		});
	});

	it("does not report stalled dispatch or missing submission for an untouched draft", async () => {
		const draft = {
			...row(),
			status: "draft",
			total: count(1201),
			accepted: count(0),
			acceptedLinked: count(0),
			linked: count(0),
			providerIds: count(0),
			delivered: count(0),
			read: count(0),
			failed: count(0),
			failedWithProviderId: count(0),
			skippedOptOut: count(0),
		};
		fetchDB.mockResolvedValueOnce(Response.json([draft]));
		const { health } = await (await request()).json();
		expect(health).toMatchObject({
			state: "no_jobs",
			attention: [],
			recipients: {
				queuedUnlinked: 1201,
				missingProviderIds: 1201,
				linkedMissingProviderIds: 0,
			},
		});
	});

	it("does not convert a linked provider ID into a delivery or treat a job as progress", async () => {
		fetchDB.mockResolvedValueOnce(
			Response.json([
				{
					...row(),
					acceptedLinked: count(7),
					linked: count(7),
					providerIds: count(7),
					accepted: count(7),
					delivered: count(0),
					read: count(0),
					failed: count(0),
					failedWithProviderId: count(0),
					skippedOptOut: count(0),
					jobs: { ...row().jobs, campaign_pending: count(1) },
				},
			]),
		);
		const { health } = await (await request()).json();
		expect(health).toMatchObject({
			state: "jobs_present",
			attention: [],
			recipients: {
				providerIds: 7,
				delivered: 0,
				read: 0,
				missingProviderIds: 1201,
			},
		});
	});

	it("reports queued work without campaign dispatch, not progress from running or accepted", async () => {
		fetchDB.mockResolvedValue(Response.json([row()]));
		const response = await request();
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toMatchObject({
			health: {
				campaignId,
				checkedAt,
				campaignStatus: "running",
				state: "attention",
				attention: expect.arrayContaining([
					"queueWithoutDispatch",
					"unlinkedAccepted",
				]),
				recipients: {
					total: 1208,
					queued: 1201,
					queuedUnlinked: 1201,
					accepted: 3,
					acceptedUnlinked: 1,
					linked: 4,
					providerIds: 2,
					missingProviderIds: 1206,
					linkedMissingProviderIds: 2,
					delivered: 1,
					read: 1,
					failed: 2,
					failedWithProviderId: 1,
					skippedOptOut: 1,
				},
			},
		});
	});
});
