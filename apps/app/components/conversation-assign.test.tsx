import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedOperatorInfo } from "@/lib/inbox-cache";
import messages from "../messages/en.json";
import { ConversationAssign } from "./conversation-assign";

const cacheState = vi.hoisted(() => ({
	cached: [] as CachedOperatorInfo[],
	clearCalls: 0,
	replaceCalls: 0,
}));

const mockedOperatorCache = vi.hoisted(() => ({
	readCachedOperators: vi.fn(() => Promise.resolve(cacheState.cached)),
	clearCachedOperators: vi.fn(() => {
		cacheState.clearCalls += 1;
		cacheState.cached = [];
		return Promise.resolve();
	}),
	replaceCachedOperators: vi.fn((operators) => {
		cacheState.replaceCalls += 1;
		cacheState.cached = operators.map(
			(operator: Omit<CachedOperatorInfo, "cachedAt">) => ({
				...operator,
				cachedAt: "2026-05-01T12:00:00.000Z",
			}),
		);
		return Promise.resolve();
	}),
}));

vi.mock("./inbox/operator-cache-context", () => ({
	useOperatorCache: () => mockedOperatorCache,
}));

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

describe("ConversationAssign cached operator menu", () => {
	beforeEach(() => {
		cleanup();
		cacheState.cached = [];
		cacheState.clearCalls = 0;
		cacheState.replaceCalls = 0;
		mockedOperatorCache.readCachedOperators.mockClear();
		mockedOperatorCache.clearCachedOperators.mockClear();
		mockedOperatorCache.replaceCachedOperators.mockClear();
	});

	afterEach(() => {
		cleanup();
	});

	it("shows cached operators immediately but blocks stale assignment clicks until refresh confirms them", async () => {
		cacheState.cached = [cachedOperator("stale-operator", "Stale Operator")];
		const assignFetch = vi.fn();
		let resolveRoster: (response: Response) => void = () => undefined;
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return new Promise<Response>((resolve) => {
					resolveRoster = resolve;
				});
			}
			assignFetch(input);
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const staleButton = await screen.findByRole("button", {
			name: /Stale Operator/,
		});
		expect((staleButton as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(staleButton);

		expect(assignFetch).not.toHaveBeenCalled();

		resolveRoster(Response.json({ operators: [] }));
		await waitFor(() => expect(cacheState.replaceCalls).toBe(1));
	});

	it("sanitizes uuid-like authoritative names before rendering or caching", async () => {
		const uuid = "123e4567-e89b-12d3-a456-426614174000";
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(
					Response.json({
						operators: [
							{
								id: uuid,
								name: uuid,
								email: uuid,
								avatar: null,
								role: "agent",
								openConversationCount: 0,
							},
						],
					}),
				);
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		expect(
			await screen.findByRole("button", { name: /Operator/ }),
		).toBeTruthy();
		expect(screen.queryByText(uuid)).toBeNull();
		await waitFor(() =>
			expect(mockedOperatorCache.replaceCachedOperators).toHaveBeenCalledWith([
				expect.objectContaining({ id: uuid, name: "Operator", email: "" }),
			]),
		);
	});

	it("clears cached operators on forbidden roster responses even after the menu closes", async () => {
		cacheState.cached = [cachedOperator("stale-operator", "Stale Operator")];
		let resolveRoster: (response: Response) => void = () => undefined;
		global.fetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveRoster = resolve;
				}),
		) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		expect(
			await screen.findByRole("button", { name: /Stale Operator/ }),
		).toBeTruthy();
		fireEvent.click(document.body);

		resolveRoster(Response.json({ error: "forbidden" }, { status: 403 }));

		await waitFor(() => expect(cacheState.clearCalls).toBe(1));
	});
});

const cachedOperator = (id: string, name: string): CachedOperatorInfo => ({
	id,
	name,
	email: `${id}@example.com`,
	avatar: null,
	role: "agent",
	openConversationCount: 0,
	cachedAt: "2026-05-01T12:00:00.000Z",
});
