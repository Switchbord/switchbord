import type { Campaign } from "@repo/domain";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/campaigns/[campaignId]/wave/route";
import { CampaignsWorkspace } from "./campaigns-workspace";

const mocks = vi.hoisted(() => ({
	auth: vi.fn(),
	access: vi.fn(),
	admin: vi.fn(),
	read: vi.fn(),
}));
vi.mock("@/hooks/use-publish-margaret-context", () => ({
	usePublishMargaretContext: vi.fn(),
}));
vi.mock("@/lib/request-scope", () => ({
	getRequestAuth: mocks.auth,
	getRequestOperatorAccess: mocks.access,
}));
vi.mock("@repo/database", () => ({
	createAdminClient: mocks.admin,
	getCampaignWaveFromSupabase: mocks.read,
}));

const campaign: Campaign = {
	id: "00000000-0000-4000-8000-000000000001",
	name: "First run",
	status: "draft",
	audience: "Synthetic",
	messageTemplate: "example",
	queuedCount: 0,
	sentCount: 0,
	deliveredCount: 0,
	readCount: 0,
	failedCount: 0,
};
const second = {
	...campaign,
	id: "00000000-0000-4000-8000-000000000002",
	name: "Second run",
};
const path = `/api/campaigns/${campaign.id}/wave`;
const request = (url = path, campaignId = campaign.id) =>
	GET(new Request(`https://app.test${url}`), {
		params: Promise.resolve({ campaignId }),
	});
const renderWorkspace = () =>
	render(
		<CampaignsWorkspace
			currentRole="member"
			initialCampaigns={[campaign, second]}
			tags={[]}
			templates={[]}
		/>,
	);
const run = {
	id: campaign.id,
	name: campaign.name,
	microTag: "Group-A",
	status: "draft",
	recipients: 10,
	queuedUnsent: 2,
	acceptedUnlinked: 1,
	linked: 6,
	withProviderId: 4,
};
const wave = {
	hasFamily: true,
	checkedAt: "2026-01-03T11:23:00Z",
	runs: [
		run,
		{
			...run,
			id: second.id,
			name: second.name,
			microTag: "Group-B",
			recipients: 5,
			queuedUnsent: 0,
			acceptedUnlinked: 0,
			linked: 5,
			withProviderId: 5,
		},
	],
};

describe("selected campaign wave", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.auth.mockResolvedValue({ userId: "user" });
		mocks.access.mockResolvedValue({
			status: "active",
			role: "member",
			workspace: { id: "current" },
		});
		mocks.admin.mockReturnValue("admin");
		mocks.read.mockResolvedValue(wave);
		vi.stubGlobal(
			"fetch",
			vi.fn((url: string) => request(url)),
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	it("loads the real GET only on demand and shows totals, individual runs and evidence limits", async () => {
		renderWorkspace();
		expect(fetch).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Inspect wave" }));
		await screen.findByText("Group-B");
		expect(fetch).toHaveBeenCalledWith(
			path,
			expect.objectContaining({ cache: "no-store" }),
		);
		expect(mocks.access).toHaveBeenCalledWith(
			expect.objectContaining({ existingMembershipOnly: true }),
		);
		expect(mocks.read).toHaveBeenCalledWith("admin", "current", campaign.id);
		const panel = within(
			screen.getByRole("region", { name: "Wave reconciliation" }),
		);
		expect(panel.getByText("2 campaigns in this wave")).toBeDefined();
		expect(
			panel.getByText("9 of 15 recipients have provider IDs"),
		).toBeDefined();
		expect(panel.getByText(/do not confirm delivery/i)).toBeDefined();
		expect(panel.getByText("Group-A")).toBeDefined();
		expect(
			panel.getByText("Queued, no message").nextElementSibling?.textContent,
		).toBe("2");
		expect(
			panel.getByText("Accepted, no message").nextElementSibling?.textContent,
		).toBe("1");
		expect(
			panel.getByText("Linked, no provider ID").nextElementSibling?.textContent,
		).toBe("2");
		expect(
			panel.getByText("Other unresolved").nextElementSibling?.textContent,
		).toBe("1");
		const secondRun = panel.getByRole("button", { name: /Group-B/ });
		fireEvent.click(secondRun);
		expect(secondRun.getAttribute("aria-expanded")).toBe("true");
		expect(panel.getByText(second.id)).toBeDefined();
		expect(
			panel
				.getAllByText("With provider ID")
				.map((label) => label.nextElementSibling?.textContent),
		).toEqual(["9", "5"]);
		expect(fetch).toHaveBeenCalledTimes(1);
		mocks.read.mockRejectedValueOnce(new Error("private-family"));
		fireEvent.click(panel.getByRole("button", { name: "Refresh wave" }));
		await panel.findByRole("alert");
		expect(panel.queryByText("Group-A")).toBeNull();
		expect(screen.queryByText(/private-family/)).toBeNull();
		mocks.read.mockResolvedValueOnce({
			...wave,
			hasFamily: false,
			runs: [run],
		});
		fireEvent.click(panel.getByRole("button", { name: "Retry wave" }));
		await panel.findByText(/no stored wave family/i);
	});

	it("does not show a late result on a different selection", async () => {
		let release!: (data: typeof wave) => void;
		mocks.read.mockReturnValue(
			new Promise<typeof wave>((resolve) => {
				release = resolve;
			}),
		);
		renderWorkspace();
		fireEvent.click(screen.getByRole("button", { name: "Inspect wave" }));
		fireEvent.click(screen.getByText(second.name));
		await act(async () => release(wave));
		expect(screen.queryByText("Group-A")).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("refuses unauthenticated, inactive, invalid and client-directed family lookups before touching the database", async () => {
		mocks.auth.mockResolvedValueOnce({});
		expect((await request()).status).toBe(401);
		mocks.access.mockResolvedValueOnce({ status: "pending" });
		expect((await request()).status).toBe(403);
		expect((await request(`${path}?batchKey=other`)).status).toBe(400);
		expect((await request(path, "not-an-id")).status).toBe(400);
		expect(mocks.admin).not.toHaveBeenCalled();
		mocks.read.mockResolvedValueOnce(null);
		const missing = await request();
		expect(missing.status).toBe(404);
		expect(missing.headers.get("cache-control")).toBe("private, no-store");
		mocks.read.mockRejectedValueOnce(new Error("private-family"));
		const failed = await request();
		expect(failed.status).toBe(503);
		expect(await failed.json()).toEqual({ error: "wave_unavailable" });
	});
});
