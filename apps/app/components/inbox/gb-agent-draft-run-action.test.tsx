import type { Message } from "@repo/domain";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import {
	GbAgentDraftRunAction,
	getLatestInboundMessageId,
} from "./gb-agent-draft-run-action";

const message = (overrides: Partial<Message> & { id: string }): Message => {
	const { id, ...rest } = overrides;
	return {
		id,
		direction: "inbound",
		deliveryStatus: "delivered",
		authorLabel: "Customer",
		body: "Vorrei un preventivo",
		createdAt: "2026-05-19T10:00:00.000Z",
		...rest,
	};
};

const renderWithIntl = (ui: React.ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{ui}
		</NextIntlClientProvider>,
	);

const accessResponse = () => ({
	ok: true,
	status: 200,
	json: async () => ({
		connectorConfigured: true,
		modes: {
			draft_reply: { allowed: true, reason: null },
			draft_with_me: { allowed: false, reason: "mode_disabled" },
			human_review_preview: { allowed: false, reason: "mode_disabled" },
		},
	}),
});

describe("getLatestInboundMessageId", () => {
	it("returns the newest inbound message even when the latest thread row is outbound", () => {
		expect(
			getLatestInboundMessageId([
				message({
					id: "inbound-old",
					createdAt: "2026-05-19T09:00:00.000Z",
				}),
				message({
					id: "outbound-newer",
					direction: "outbound",
					createdAt: "2026-05-19T10:00:00.000Z",
				}),
				message({
					id: "inbound-new",
					createdAt: "2026-05-19T09:30:00.000Z",
				}),
			]),
		).toBe("inbound-new");
	});

	it("ignores outbound and internal messages", () => {
		expect(
			getLatestInboundMessageId([
				message({ id: "out", direction: "outbound" }),
				message({ id: "internal", direction: "internal" }),
			]),
		).toBeNull();
	});
});

describe("GbAgentDraftRunAction", () => {
	beforeEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("posts the latest inbound message id and reports queued state", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		const onQueued = vi.fn();

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[
					message({ id: "inbound-1" }),
					message({
						id: "outbound-1",
						direction: "outbound",
						createdAt: "2026-05-19T10:10:00.000Z",
					}),
				]}
				onQueued={onQueued}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: "GB draft" }));

		await waitFor(() => expect(onQueued).toHaveBeenCalledWith("job-1"));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/inbox/conversations/conv-1/connector-drafts/gb-agent",
			expect.objectContaining({
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					inboundMessageId: "inbound-1",
					mode: "draft_reply",
				}),
			}),
		);
		expect(screen.getByText("GB agent draft queued")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: "GB draft" }).hasAttribute("disabled"),
		).toBe(true);
	});

	it("treats duplicate queue responses as a soft queued state", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
				if (!init && input.toString() === "/api/inbox/gb-agent/access") {
					return Promise.resolve(accessResponse());
				}
				return Promise.resolve({
					ok: false,
					status: 409,
					json: async () => ({ error: "connector_draft_run_already_queued" }),
				});
			}),
		);

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: "GB draft" }));

		await screen.findByText("GB agent draft already queued");
		expect(
			screen.getByRole("button", { name: "GB draft" }).hasAttribute("disabled"),
		).toBe(true);
	});

	it("disables the trigger when no inbound message is available", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse()));
		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "out", direction: "outbound" })]}
			/>,
		);

		expect(
			(
				await screen.findByRole("button", { name: "No inbound message" })
			).hasAttribute("disabled"),
		).toBe(true);
	});

	it("does not trigger while a pending draft is already visible", async () => {
		const fetchMock = vi.fn().mockResolvedValue(accessResponse());
		vi.stubGlobal("fetch", fetchMock);
		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				pendingDraftCount={1}
			/>,
		);

		const button = await screen.findByRole("button", { name: "Draft pending" });
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.click(button);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith("/api/inbox/gb-agent/access");
	});

	it("hides the trigger when GB-Agent draft-reply access is denied", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					connectorConfigured: true,
					modes: { draft_reply: { allowed: false, reason: "not_allowlisted" } },
				}),
			}),
		);

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "GB draft" })).toBeNull(),
		);
	});
});
