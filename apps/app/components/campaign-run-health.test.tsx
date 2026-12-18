import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { CampaignRunHealth } from "./campaign-run-health";
import { CampaignsWorkspace } from "./campaigns-workspace";

vi.mock("@/hooks/use-publish-margaret-context", () => ({
	usePublishMargaretContext: vi.fn(),
}));

const campaignId = "20000000-0000-4000-8000-000000000001";
const nextId = "20000000-0000-4000-8000-000000000002";
const jobs = { pending: 0, running: 0, rate_limited: 0 };
const health = {
	campaignId,
	campaignStatus: "running",
	checkedAt: "2026-10-12T10:20:00.000Z",
	recipients: {
		total: 15,
		queued: 0,
		queuedUnlinked: 0,
		accepted: 4,
		acceptedUnlinked: 2,
		linked: 13,
		providerIds: 11,
		delivered: 8,
		read: 6,
		failed: 1,
		failedWithProviderId: 1,
		skippedOptOut: 0,
	},
	jobs: { campaign: jobs, message: jobs, stale: 0 },
};
const panel = (id = campaignId, refreshKey?: string) => (
	<NextIntlClientProvider locale="en" messages={en}>
		<CampaignRunHealth campaignId={id} refreshKey={refreshKey} />
	</NextIntlClientProvider>
);
const get = vi.fn<typeof fetch>();

describe("CampaignRunHealth", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", get.mockReset());
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("only reads health for the selected campaign in the workspace", async () => {
		const campaign = {
			id: campaignId,
			name: "First wave",
			status: "running" as const,
			messageTemplate: "fixture_v1",
			audience: "Fixture",
			queuedCount: 0,
			sentCount: 0,
			deliveredCount: 0,
			readCount: 0,
			failedCount: 0,
		};
		const reads: string[] = [];
		get.mockImplementation(async (input) => {
			const url = String(input);
			if (!url.endsWith("/health")) return Response.json({});
			reads.push(url);
			return Response.json({
				health: {
					...health,
					campaignId: url.includes(nextId) ? nextId : campaignId,
				},
			});
		});
		render(
			<NextIntlClientProvider locale="en" messages={en}>
				<CampaignsWorkspace
					currentRole="member"
					initialCampaigns={[
						campaign,
						{ ...campaign, id: nextId, name: "Second wave" },
					]}
					tags={[]}
					templates={[]}
				/>
			</NextIntlClientProvider>,
		);
		await screen.findByText("11 / 15");
		expect(reads).toEqual([`/api/campaigns/${campaignId}/health`]);
		fireEvent.click(screen.getByText("Second wave"));
		expect(screen.queryByText("11 / 15")).toBeNull();
		await screen.findByText("11 / 15");
		expect(reads).toEqual([
			`/api/campaigns/${campaignId}/health`,
			`/api/campaigns/${nextId}/health`,
		]);
	});

	it("resets same-campaign evidence when the lifecycle key changes, not on unrelated renders", async () => {
		get
			.mockResolvedValueOnce(
				Response.json({ health: { ...health, campaignStatus: "draft" } }),
			)
			.mockResolvedValueOnce(Response.json({ health }));
		const view = render(panel(campaignId, "draft"));
		await screen.findByText(/draft has jobs or prior results/i);
		view.rerender(panel(campaignId, "draft"));
		expect(screen.getByText("11 / 15")).toBeDefined();
		view.rerender(panel(campaignId, "running"));
		expect(screen.queryByText("11 / 15")).toBeNull();
		expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true);
		expect(await screen.findByText(/marked running/i)).toBeDefined();
		expect(get.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
			[`/api/campaigns/${campaignId}/health`, "GET"],
			[`/api/campaigns/${campaignId}/health`, "GET"],
		]);
	});

	it("shows unavailable instead of hanging or polling if a request times out", async () => {
		vi.useFakeTimers();
		get.mockReturnValue(new Promise(() => {}));
		render(panel());
		await act(async () => {
			await vi.advanceTimersByTimeAsync(15_000);
		});
		expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true);
		expect(screen.getByRole("alert").textContent).toMatch(/unavailable/i);
		expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
		expect(get).toHaveBeenCalledTimes(1);
	});

	it("separates recorded running, queue, provider and receipt evidence with only a refresh action", async () => {
		get.mockResolvedValue(Response.json({ health }));
		render(panel());
		expect(await screen.findByText(/marked running/i)).toBeDefined();
		expect(screen.getByText(/accepted recipients lack/i)).toBeDefined();
		expect(screen.getByText("11 / 15")).toBeDefined();
		expect(
			screen.getByText("Delivered (includes read)").nextElementSibling
				?.textContent,
		).toBe("8");
		expect(screen.getByText("Read").nextElementSibling?.textContent).toBe("6");
		expect(screen.getByText("2026-10-12 10:20 UTC")).toBeDefined();
		expect(screen.getAllByRole("button")).toHaveLength(1);
		expect(get).toHaveBeenCalledTimes(1);
		expect(get).toHaveBeenCalledWith(
			`/api/campaigns/${campaignId}/health`,
			expect.objectContaining({ cache: "no-store", method: "GET" }),
		);
	});

	it("clears old evidence on failure and retries only on demand", async () => {
		get
			.mockResolvedValueOnce(Response.json({ health }))
			.mockResolvedValueOnce(
				Response.json({ detail: "private-fixture" }, { status: 503 }),
			)
			.mockResolvedValueOnce(
				Response.json({
					health: { ...health, checkedAt: "2026-10-12T10:40:00.000Z" },
				}),
			);
		render(panel());
		await screen.findByText("11 / 15");
		const refresh = screen.getByRole("button", { name: "Refresh status" });
		fireEvent.click(refresh);
		expect((await screen.findByRole("alert")).textContent).toMatch(
			/unavailable/i,
		);
		expect(screen.queryByText(/private-fixture/)).toBeNull();
		expect(screen.queryByText("11 / 15")).toBeNull();
		expect(get).toHaveBeenCalledTimes(2);
		fireEvent.click(refresh);
		expect(await screen.findByText("2026-10-12 10:40 UTC")).toBeDefined();
		expect(get.mock.calls.map(([, options]) => options?.method)).toEqual([
			"GET",
			"GET",
			"GET",
		]);
	});

	it("aborts a superseded request and ignores its late success", async () => {
		let resolveLate!: (response: Response) => void;
		get
			.mockReturnValueOnce(
				new Promise((resolve) => {
					resolveLate = resolve;
				}),
			)
			.mockResolvedValueOnce(
				Response.json({
					health: {
						...health,
						campaignId: nextId,
						campaignStatus: "draft",
						recipients: { ...health.recipients, total: 17 },
					},
				}),
			);
		const view = render(panel());
		await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
		view.rerender(panel(nextId));
		expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true);
		expect(await screen.findByText("11 / 17")).toBeDefined();
		expect(screen.getByText(/draft has jobs or prior results/i)).toBeDefined();
		await act(async () => {
			resolveLate(Response.json({ health }));
		});
		expect(screen.queryByText("11 / 15")).toBeNull();
		expect(screen.getByText("11 / 17")).toBeDefined();
		expect(get.mock.calls.map(([url]) => url)).toEqual([
			`/api/campaigns/${campaignId}/health`,
			`/api/campaigns/${nextId}/health`,
		]);
		view.rerender(panel());
		expect(screen.queryByText("11 / 17")).toBeNull();
	});

	it.each([
		{},
		{ ...health, campaignId: nextId },
		{ ...health, jobs: {} },
	])("rejects incomplete or wrong-campaign results", async (invalid) => {
		get.mockResolvedValue(Response.json({ health: invalid }));
		render(panel());
		expect(await screen.findByRole("alert")).toBeDefined();
		expect(screen.queryByText("11 / 15")).toBeNull();
	});
});
