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
import { useInboxStore } from "@/stores";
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

const createDeferred = <T,>() => {
	let resolvePromise: ((value: T | PromiseLike<T>) => void) | null = null;
	let rejectPromise: ((reason?: unknown) => void) | null = null;
	const promise = new Promise<T>((resolve, reject) => {
		resolvePromise = resolve;
		rejectPromise = reject;
	});
	return {
		promise,
		resolve: (value: T | PromiseLike<T>) => {
			if (!resolvePromise) {
				throw new Error("deferred_uninitialized");
			}
			resolvePromise(value);
		},
		reject: (reason?: unknown) => {
			if (!rejectPromise) {
				throw new Error("deferred_uninitialized");
			}
			rejectPromise(reason);
		},
	};
};
describe("ConversationAssign cached operator menu", () => {
	beforeEach(() => {
		cleanup();
		cacheState.cached = [];
		cacheState.clearCalls = 0;
		cacheState.replaceCalls = 0;
		mockedOperatorCache.readCachedOperators.mockClear();
		mockedOperatorCache.clearCachedOperators.mockClear();
		mockedOperatorCache.replaceCachedOperators.mockClear();
		useInboxStore.setState({ pendingAssignments: {} });
	});

	afterEach(() => {
		cleanup();
	});

	it("allows cached assignment clicks immediately before authoritative roster refresh completes", async () => {
		cacheState.cached = [
			cachedOperator("operator-1", "First Operator"),
			cachedOperator("operator-2", "Second Operator"),
		];
		let resolveRoster: (response: Response) => void = () => undefined;
		const assignCalls: string[] = [];
		global.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return new Promise<Response>((resolve) => {
					resolveRoster = resolve;
				});
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : {};
				assignCalls.push(body.operatorId ?? "unassign");
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId={null}
				currentAssignees={[]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const firstButton = await screen.findByRole("button", {
			name: /First Operator/,
		});
		expect((firstButton as HTMLButtonElement).disabled).toBe(false);
		fireEvent.click(firstButton);

		expect(screen.getByRole("button", { name: /First Operator/ })).toBeTruthy();
		await waitFor(() => expect(assignCalls).toEqual(["operator-1"]));

		resolveRoster(
			Response.json({
				operators: [cachedOperator("operator-1", "First Operator")],
			}),
		);
		await waitFor(() => expect(cacheState.replaceCalls).toBe(1));
	});

	it("keeps additive optimistic label and sends additive queued assignments", async () => {
		cacheState.cached = [
			cachedOperator("operator-1", "First Operator"),
			cachedOperator("operator-2", "Second Operator"),
		];
		const assignCalls: string[] = [];
		const firstAssignDeferred = createDeferred<Response>();
		let firstAssignPending = true;
		global.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(
					Response.json({
						operators: [
							cachedOperator("operator-1", "First Operator"),
							cachedOperator("operator-2", "Second Operator"),
						],
					}),
				);
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : {};
				assignCalls.push(body.operatorId ?? "unassign");
				if (body.operatorId === "operator-1" && firstAssignPending) {
					firstAssignPending = false;
					return firstAssignDeferred.promise;
				}
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId={null}
				currentAssignees={[]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const firstOperator = await screen.findByRole("button", {
			name: /First Operator/,
		});

		fireEvent.click(firstOperator);
		expect(screen.getByRole("button", { name: /First Operator/ })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /First Operator/ }));
		const secondOperatorAfterReopen = await screen.findByRole("button", {
			name: /Second Operator/,
		});
		fireEvent.click(secondOperatorAfterReopen);

		expect(
			screen.getByRole("button", { name: /First Operator, Second Operator/ }),
		).toBeTruthy();
		expect(assignCalls).toEqual(["operator-1"]);

		firstAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(assignCalls).toEqual(["operator-1", "operator-2"]),
		);
		expect(
			useInboxStore.getState().pendingAssignments["conv-1"],
		).toBeUndefined();
	});

	it("coalesces redundant rapid same-operator clicks while assignment is in flight", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		const assignCalls: string[] = [];
		const firstAssignDeferred = createDeferred<Response>();
		let firstAssignPending = true;
		global.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(
					Response.json({
						operators: [cachedOperator("operator-1", "First Operator")],
					}),
				);
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : {};
				assignCalls.push(body.operatorId ?? "unassign");
				if (firstAssignPending) {
					firstAssignPending = false;
					return firstAssignDeferred.promise;
				}
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId={null}
				currentAssignees={[]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const firstOperator = await screen.findByRole("button", {
			name: /First Operator/,
		});
		fireEvent.click(firstOperator);

		fireEvent.click(screen.getByRole("button", { name: /First Operator/ }));
		const firstOperatorButtons = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const repeatedOperatorButton =
			firstOperatorButtons[firstOperatorButtons.length - 1];
		expect(repeatedOperatorButton).toBeTruthy();
		if (!repeatedOperatorButton) {
			throw new Error("missing_repeated_operator_button");
		}
		fireEvent.click(repeatedOperatorButton);

		expect(assignCalls).toEqual(["operator-1"]);

		firstAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(
				useInboxStore.getState().pendingAssignments["conv-1"],
			).toBeUndefined(),
		);
		expect(assignCalls).toEqual(["operator-1"]);
	});

	it("shows inline status/error feedback and clears error on retry", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		const assignCalls: string[] = [];
		const firstAssignDeferred = createDeferred<Response>();
		const secondAssignDeferred = createDeferred<Response>();
		let assignRequestCount = 0;
		global.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(
					Response.json({
						operators: [cachedOperator("operator-1", "First Operator")],
					}),
				);
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : {};
				assignCalls.push(body.operatorId ?? "unassign");
				assignRequestCount += 1;
				if (assignRequestCount === 1) {
					return firstAssignDeferred.promise;
				}
				if (assignRequestCount === 2) {
					return secondAssignDeferred.promise;
				}
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId={null}
				currentAssignees={[]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const firstOperator = await screen.findByRole("button", {
			name: /First Operator/,
		});
		fireEvent.click(firstOperator);

		fireEvent.click(screen.getByRole("button", { name: /First Operator/ }));
		expect(await screen.findByText("Saving…")).toBeTruthy();

		firstAssignDeferred.resolve(
			Response.json({ error: "assignment_failed" }, { status: 500 }),
		);
		await waitFor(() => expect(screen.getByText(/Sync failed:/)).toBeTruthy());
		expect(screen.getByText(/HTTP 500/)).toBeTruthy();

		const retryButtons = screen.getAllByRole("button", {
			name: /First Operator/,
		});
		const retryOperatorButton = retryButtons[retryButtons.length - 1];
		expect(retryOperatorButton).toBeTruthy();
		if (!retryOperatorButton) {
			throw new Error("missing_retry_operator_button");
		}
		fireEvent.click(retryOperatorButton);
		fireEvent.click(screen.getByRole("button", { name: /First Operator/ }));
		await waitFor(() => expect(screen.queryByText(/Sync failed:/)).toBeNull());
		expect(screen.getByText("Saving…")).toBeTruthy();

		secondAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(
				useInboxStore.getState().pendingAssignments["conv-1"],
			).toBeUndefined(),
		);
		await waitFor(() => expect(screen.queryByText("Saving…")).toBeNull());
		expect(assignCalls).toEqual(["operator-1", "operator-1"]);
	});

	it("uses assignee names passed from conversation payload before roster fetch", () => {
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return new Promise<Response>(() => {
					// never resolve; ensures no roster hydration path is needed for label
				});
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId="operator-1"
				currentAssigneeIds={["operator-1", "operator-2"]}
				currentAssignees={[
					{
						id: "operator-1",
						name: "Alice",
						email: "alice@example.com",
						avatar: undefined,
						role: "agent",
					},
					{
						id: "operator-2",
						name: "Bob",
						email: "bob@example.com",
						avatar: undefined,
						role: "agent",
					},
				]}
			/>,
		);

		expect(screen.getByRole("button", { name: /Alice, Bob/ })).toBeTruthy();
		expect(
			screen.queryByRole("button", { name: /Assigned operator/ }),
		).toBeNull();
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
