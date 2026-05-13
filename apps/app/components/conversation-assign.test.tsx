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
		vi.useRealTimers();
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
		const firstButtons = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const firstButton = firstButtons[firstButtons.length - 1];
		expect(firstButton).toBeTruthy();
		if (!firstButton) {
			throw new Error("missing_first_operator_button");
		}
		expect((firstButton as HTMLButtonElement).disabled).toBe(false);
		fireEvent.click(firstButton);

		expect(
			screen.getAllByRole("button", { name: /First Operator/ }).length,
		).toBeGreaterThan(0);
		await waitFor(() => expect(assignCalls).toEqual(["operator-1"]));

		resolveRoster(
			Response.json({
				operators: [cachedOperator("operator-1", "First Operator")],
			}),
		);
		await waitFor(() => expect(cacheState.replaceCalls).toBe(1));
	});

	it("coalesces queued additive clicks to the latest target assignee set", async () => {
		cacheState.cached = [
			cachedOperator("operator-1", "First Operator"),
			cachedOperator("operator-2", "Second Operator"),
		];
		const assignCalls: Array<{ intent?: string; operatorId?: string }> = [];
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
				assignCalls.push({
					intent: body.intent,
					operatorId: body.operatorId,
				});
				if (
					body.intent === "assign" &&
					body.operatorId === "operator-1" &&
					firstAssignPending
				) {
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
		const firstOperatorRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const firstOperator = firstOperatorRows[firstOperatorRows.length - 1];
		expect(firstOperator).toBeTruthy();
		if (!firstOperator) {
			throw new Error("missing_first_operator_row");
		}
		fireEvent.click(firstOperator);

		expect(
			screen.getAllByRole("button", { name: /First Operator/ }).length,
		).toBeGreaterThan(0);
		expect(assignCalls).toEqual([
			{ intent: "assign", operatorId: "operator-1" },
		]);

		const secondOperatorRows = await screen.findAllByRole("button", {
			name: /Second Operator/,
		});
		const secondOperator = secondOperatorRows[secondOperatorRows.length - 1];
		expect(secondOperator).toBeTruthy();
		if (!secondOperator) {
			throw new Error("missing_second_operator_row");
		}
		fireEvent.click(secondOperator);
		expect(
			screen.getByRole("button", { name: /First Operator, Second Operator/ }),
		).toBeTruthy();

		const firstOperatorRowsAfterSecondAssign = await screen.findAllByRole(
			"button",
			{ name: /First Operator/ },
		);
		const toggledFirstOperator =
			firstOperatorRowsAfterSecondAssign[
				firstOperatorRowsAfterSecondAssign.length - 1
			];
		expect(toggledFirstOperator).toBeTruthy();
		if (!toggledFirstOperator) {
			throw new Error("missing_toggled_first_operator");
		}
		fireEvent.click(toggledFirstOperator);
		expect(
			screen.getAllByRole("button", { name: /Second Operator/ }).length,
		).toBeGreaterThan(0);

		firstAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(assignCalls).toEqual([
				{ intent: "assign", operatorId: "operator-1" },
				{ intent: "assign", operatorId: "operator-2" },
				{ intent: "remove_assignee", operatorId: "operator-1" },
			]),
		);
		expect(
			useInboxStore.getState().pendingAssignments["conv-1"],
		).toBeUndefined();
	});
	it("coalesces rapid assign-then-unassign-then-assign clicks to no redundant requests", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		const assignCalls: Array<{ intent?: string; operatorId?: string }> = [];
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
				assignCalls.push({ intent: body.intent, operatorId: body.operatorId });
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
		const firstOperatorRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const firstOperator = firstOperatorRows[firstOperatorRows.length - 1];
		expect(firstOperator).toBeTruthy();
		if (!firstOperator) {
			throw new Error("missing_first_operator_row");
		}
		fireEvent.click(firstOperator);
		const firstOperatorRowsAfterFirstAssign = await screen.findAllByRole(
			"button",
			{ name: /First Operator/ },
		);
		const removeOnlyAssigneeRow =
			firstOperatorRowsAfterFirstAssign[
				firstOperatorRowsAfterFirstAssign.length - 1
			];
		expect(removeOnlyAssigneeRow).toBeTruthy();
		if (!removeOnlyAssigneeRow) {
			throw new Error("missing_remove_only_assignee_row");
		}
		fireEvent.click(removeOnlyAssigneeRow);

		const firstOperatorRowsAfterUnassign = await screen.findAllByRole(
			"button",
			{ name: /First Operator/ },
		);
		const reassignAfterUnassignRow =
			firstOperatorRowsAfterUnassign[firstOperatorRowsAfterUnassign.length - 1];
		expect(reassignAfterUnassignRow).toBeTruthy();
		if (!reassignAfterUnassignRow) {
			throw new Error("missing_reassign_after_unassign_row");
		}
		fireEvent.click(reassignAfterUnassignRow);

		expect(assignCalls).toEqual([
			{ intent: "assign", operatorId: "operator-1" },
		]);

		firstAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(assignCalls).toEqual([
				{ intent: "assign", operatorId: "operator-1" },
			]),
		);
		await waitFor(() =>
			expect(
				useInboxStore.getState().pendingAssignments["conv-1"],
			).toBeUndefined(),
		);
	});

	it("shows inline status/error feedback and clears error on retry", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		const assignCalls: Array<{ intent?: string; operatorId?: string }> = [];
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
				assignCalls.push({ intent: body.intent, operatorId: body.operatorId });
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
		const firstOperatorRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const firstOperator = firstOperatorRows[firstOperatorRows.length - 1];
		expect(firstOperator).toBeTruthy();
		if (!firstOperator) {
			throw new Error("missing_first_operator_row");
		}
		fireEvent.click(firstOperator);
		expect((await screen.findAllByText("Saving…")).length).toBeGreaterThan(0);

		firstAssignDeferred.resolve(
			Response.json({ error: "assignment_failed" }, { status: 500 }),
		);
		await waitFor(() => expect(screen.getByText(/Sync failed:/)).toBeTruthy());
		expect(screen.getAllByText("Failed").length).toBeGreaterThan(0);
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
		await waitFor(() => expect(screen.queryByText(/Sync failed:/)).toBeNull());
		expect(screen.getAllByText("Saving…").length).toBeGreaterThan(0);

		secondAssignDeferred.resolve(Response.json({ success: true }));
		await waitFor(() =>
			expect(
				useInboxStore.getState().pendingAssignments["conv-1"],
			).toBeUndefined(),
		);
		await waitFor(() => expect(screen.queryByText("Saving…")).toBeNull());
		expect(assignCalls).toEqual([
			{ intent: "assign", operatorId: "operator-1" },
			{ intent: "assign", operatorId: "operator-1" },
		]);
	});

	it("keeps undo visible after a destructive assignment save and applies it", async () => {
		cacheState.cached = [
			cachedOperator("operator-1", "First Operator"),
			cachedOperator("operator-2", "Second Operator"),
		];
		const assignCalls: Array<{ intent?: string; operatorId?: string }> = [];
		global.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(Response.json({ operators: cacheState.cached }));
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : {};
				assignCalls.push({ intent: body.intent, operatorId: body.operatorId });
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		const assignees = [
			{
				id: "operator-1",
				name: "First Operator",
				email: "first@example.com",
				avatar: undefined,
				role: "agent" as const,
			},
			{
				id: "operator-2",
				name: "Second Operator",
				email: "second@example.com",
				avatar: undefined,
				role: "agent" as const,
			},
		];
		const { rerender } = renderWithIntl(
			<ConversationAssign
				conversationId="conv-1"
				currentAssigneeId="operator-1"
				currentAssigneeIds={["operator-1", "operator-2"]}
				currentAssignees={assignees}
			/>,
		);

		fireEvent.click(
			screen.getByRole("button", { name: /First Operator, Second Operator/ }),
		);
		await waitFor(() =>
			expect(screen.getAllByText("Remove").length).toBeGreaterThan(0),
		);
		const removeRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const removeFirstRow = removeRows.find((row) =>
			(row.textContent ?? "").includes("Remove"),
		);
		expect(removeFirstRow).toBeTruthy();
		if (!removeFirstRow) {
			throw new Error("missing_remove_first_row");
		}
		fireEvent.click(removeFirstRow);

		await waitFor(() =>
			expect(assignCalls).toEqual([
				{ intent: "remove_assignee", operatorId: "operator-1" },
			]),
		);
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<ConversationAssign
					conversationId="conv-1"
					currentAssigneeId="operator-2"
					currentAssigneeIds={["operator-2"]}
					currentAssignees={assignees}
				/>
			</NextIntlClientProvider>,
		);
		await waitFor(() => expect(screen.getByText("Undo")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		await waitFor(() =>
			expect(assignCalls).toEqual([
				{ intent: "remove_assignee", operatorId: "operator-1" },
				{ intent: "assign", operatorId: "operator-1" },
			]),
		);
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

	it("shows saved feedback on the trigger after successful assignment", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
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
				expect(body.intent).toBe("assign");
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const firstOperatorRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const firstOperatorRow = firstOperatorRows[firstOperatorRows.length - 1];
		expect(firstOperatorRow).toBeTruthy();
		if (!firstOperatorRow) {
			throw new Error("missing_first_operator_row");
		}
		fireEvent.click(firstOperatorRow);

		await waitFor(() =>
			expect(screen.queryByTestId("assignment-saved-indicator")).toBeTruthy(),
		);
		expect(screen.getAllByText("Saved").length).toBeGreaterThan(0);
	});

	it("keeps menu open after click and closes after pointer leaves threshold post-debounce", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(
					Response.json({
						operators: [cachedOperator("operator-1", "First Operator")],
					}),
				);
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const optionRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const optionRow = optionRows[optionRows.length - 1];
		expect(optionRow).toBeTruthy();
		if (!optionRow) {
			throw new Error("missing_option_row");
		}
		fireEvent.click(optionRow);

		expect(screen.queryByText("Unassign all")).toBeTruthy();
		await new Promise((resolve) => window.setTimeout(resolve, 1050));
		fireEvent.pointerMove(document, { clientX: 9999, clientY: 9999 });
		await waitFor(() => expect(screen.queryByText("Unassign all")).toBeNull());
	}, 10000);

	it("keeps menu open while pointer remains within threshold after debounce", async () => {
		cacheState.cached = [cachedOperator("operator-1", "First Operator")];
		let pendingOperatorRequest: Promise<Response> | null = null;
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
				expect(body.intent).toBe("assign");
				pendingOperatorRequest = new Promise<Response>((resolve) => {
					window.setTimeout(
						() => resolve(Response.json({ success: true })),
						1800,
					);
				});
				return pendingOperatorRequest;
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const optionRows = await screen.findAllByRole("button", {
			name: /First Operator/,
		});
		const optionRow = optionRows[optionRows.length - 1];
		expect(optionRow).toBeTruthy();
		if (!optionRow) {
			throw new Error("missing_scroll_option_row");
		}
		fireEvent.click(optionRow);
		await new Promise((resolve) => window.setTimeout(resolve, 1050));
		fireEvent.pointerMove(document, { clientX: 0, clientY: 0 });
		expect(screen.queryByText("Unassign all")).toBeTruthy();
		if (pendingOperatorRequest) {
			await pendingOperatorRequest;
		}
	}, 10000);

	it("resets search term when the popover auto-closes", async () => {
		cacheState.cached = [
			cachedOperator("operator-2", "Second Operator"),
			...Array.from({ length: 20 }, (_, index) =>
				cachedOperator(`operator-${index + 10}`, `Operator ${index + 10}`),
			),
		];
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return Promise.resolve(Response.json({ operators: cacheState.cached }));
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		const search = await screen.findByPlaceholderText("Search operators…");
		fireEvent.change(search, { target: { value: "Second" } });
		expect(
			screen.queryByRole("button", { name: /Second Operator/ }),
		).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Operator 10/ })).toBeNull();

		const optionRows = await screen.findAllByRole("button", {
			name: /Second Operator/,
		});
		const optionRow = optionRows[optionRows.length - 1];
		expect(optionRow).toBeTruthy();
		if (!optionRow) {
			throw new Error("missing_second_operator_row");
		}
		fireEvent.click(optionRow);

		await new Promise((resolve) => window.setTimeout(resolve, 1050));
		fireEvent.pointerMove(document, { clientX: 9999, clientY: 9999 });
		await waitFor(() => expect(screen.queryByText("Unassign all")).toBeNull());

		fireEvent.click(screen.getByRole("button", { name: /Unassigned/ }));
		const reopenedSearch =
			await screen.findByPlaceholderText("Search operators…");
		expect((reopenedSearch as HTMLInputElement).value).toBe("");
		expect(screen.queryByRole("button", { name: /Operator 10/ })).toBeTruthy();
	});

	it("stabilizes operator order across cache and authoritative refresh", async () => {
		cacheState.cached = [
			cachedOperator("operator-a", "Alpha"),
			cachedOperator("operator-b", "Beta"),
			cachedOperator("operator-c", "Gamma"),
		];
		let resolveRoster: (response: Response) => void = () => undefined;
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/workspaces/operators") {
				return new Promise<Response>((resolve) => {
					resolveRoster = resolve;
				});
			}
			if (url.includes("/api/conversations/conv-1/assign")) {
				return Promise.resolve(Response.json({ success: true }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as unknown as typeof fetch;

		renderWithIntl(
			<ConversationAssign conversationId="conv-1" currentAssigneeId={null} />,
		);

		fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
		await screen.findByRole("button", { name: /Alpha/ });
		const namesInOrder = () =>
			screen
				.getAllByRole("button")
				.map((element) => element.textContent ?? "")
				.filter((text) =>
					["Alpha", "Beta", "Gamma"].some((name) => text.includes(name)),
				)
				.map((text) => {
					if (text.includes("Alpha")) return "Alpha";
					if (text.includes("Beta")) return "Beta";
					return "Gamma";
				});
		expect(namesInOrder().slice(0, 3)).toEqual(["Alpha", "Beta", "Gamma"]);

		resolveRoster(
			Response.json({
				operators: [
					cachedOperator("operator-b", "Beta"),
					cachedOperator("operator-a", "Alpha"),
					cachedOperator("operator-c", "Gamma"),
				],
			}),
		);

		await waitFor(() => expect(cacheState.replaceCalls).toBe(1));
		expect(namesInOrder().slice(0, 3)).toEqual(["Alpha", "Beta", "Gamma"]);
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
