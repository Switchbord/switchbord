import type { ConversationLabel } from "@repo/database";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { LabelPicker, mergeLabelsById } from "./label-picker";

// The content is always rendered. `openPopover()` reports an open through the
// picker's `onOpenChange`, like clicking the real trigger.
const popover = vi.hoisted(() => ({
	onOpenChange: undefined as undefined | ((open: boolean) => void),
}));
const openPopover = () => popover.onOpenChange?.(true);

vi.mock("@repo/design-system/components/ui/popover", () => ({
	Popover: ({
		children,
		onOpenChange,
	}: {
		children: ReactNode;
		onOpenChange?: (open: boolean) => void;
	}) => {
		popover.onOpenChange = onOpenChange;
		return <div>{children}</div>;
	},
	PopoverContent: ({ children }: { children: ReactNode }) => (
		<div>{children}</div>
	),
	PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@repo/design-system/components/ui/scroll-area", () => ({
	ScrollArea: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const labels: ConversationLabel[] = [
	{
		id: "label-urgent",
		workspace_id: "ws-1",
		name: "Urgent",
		color: "#dc2626",
		created_at: "2026-05-02T10:00:00.000Z",
		source: "user",
	},
	{
		id: "label-follow-up",
		workspace_id: "ws-1",
		name: "Follow up",
		color: "#2563eb",
		created_at: "2026-05-02T10:00:00.000Z",
		source: "user",
	},
];

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

describe("LabelPicker", () => {
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	beforeEach(() => {
		vi.restoreAllMocks();
		global.fetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/labels") {
				return Response.json({ labels });
			}
			if (url === "/api/conversations/conv-a/labels") {
				if (typeof input === "string") {
					return Response.json({ labels: [] });
				}
				return Response.json({ success: true });
			}
			if (url === "/api/conversations/conv-b/labels") {
				return Response.json({ labels: [] });
			}
			if (url.includes("/api/conversations/")) {
				return Response.json({ success: true });
			}
			throw new Error(`Unhandled fetch ${url}`);
		}) as typeof fetch;
	});

	it("does not carry active labels across conversation switches", async () => {
		const { rerender } = renderWithIntl(
			<LabelPicker conversationId="conv-a" />,
		);

		fireEvent.click(screen.getByRole("button", { name: /label/i }));
		await screen.findByRole("button", { name: /urgent/i });
		fireEvent.click(screen.getByRole("button", { name: /urgent/i }));

		// Wait until Urgent is really active: its badge renders next to the
		// picker option, so there are two "Urgent" nodes.
		await waitFor(() => expect(screen.getAllByText("Urgent")).toHaveLength(2));

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<LabelPicker conversationId="conv-b" />
			</NextIntlClientProvider>,
		);

		expect(screen.queryByText("Urgent")).toBeNull();
	});

	it("with workspace labels from the parent, a conversation switch fetches only the conversation's labels (frontend audit #8)", async () => {
		const fetchMock = vi.mocked(global.fetch);
		const { rerender } = renderWithIntl(
			<LabelPicker conversationId="conv-a" workspaceLabels={labels} />,
		);
		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/conversations/conv-a/labels",
				expect.anything(),
			),
		);
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<LabelPicker conversationId="conv-b" workspaceLabels={labels} />
			</NextIntlClientProvider>,
		);
		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/conversations/conv-b/labels",
				expect.anything(),
			),
		);
		const urls = fetchMock.mock.calls.map(([input]) => String(input));
		expect(urls).not.toContain("/api/labels");
		// The provided list is what the picker offers.
		expect(
			await screen.findByRole("button", { name: /urgent/i }),
		).toBeDefined();
	});

	const created: ConversationLabel = {
		id: "label-new",
		workspace_id: "ws-1",
		name: "Brand new",
		color: "#16a34a",
		created_at: "2026-05-02T10:00:00.000Z",
		source: "user",
	};
	// A parent holding the list in state, like InboxWorkspace.
	const latestParentLabels: { current: readonly ConversationLabel[] } = {
		current: [],
	};
	const ParentWithLabels = ({
		initial,
	}: {
		readonly initial: readonly ConversationLabel[];
	}) => {
		const [workspaceLabels, setWorkspaceLabels] = useState(initial);
		latestParentLabels.current = workspaceLabels;
		return (
			<LabelPicker
				conversationId="conv-a"
				workspaceLabels={workspaceLabels}
				onWorkspaceLabelsChange={setWorkspaceLabels}
			/>
		);
	};
	const createLabel = async (name: string) => {
		fireEvent.change(screen.getByPlaceholderText(/search/i), {
			target: { value: name },
		});
		fireEvent.click(
			await screen.findByRole("button", { name: new RegExp(name, "i") }),
		);
	};

	it("with workspace labels from the parent, opening refreshes them and a created label is merged in", async () => {
		const fetchMock = vi.mocked(global.fetch);
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/labels" && init?.method === "POST") {
				return Response.json({ label: created });
			}
			if (url === "/api/labels") return Response.json({ labels });
			if (url.endsWith("/labels") && !init?.method) {
				return Response.json({ labels: [] });
			}
			return Response.json({ success: true });
		});
		renderWithIntl(
			<ParentWithLabels initial={[labels[0] as ConversationLabel]} />,
		);
		act(() => openPopover());
		await waitFor(() => expect(latestParentLabels.current).toEqual(labels));
		await createLabel("Brand new");
		await waitFor(() =>
			expect(latestParentLabels.current).toEqual([...labels, created]),
		);
	});

	it("an older popover refresh landing after a create does not drop the new label", async () => {
		let answerRefresh: (() => void) | null = null;
		const fetchMock = vi.mocked(global.fetch);
		fetchMock.mockImplementation((input, init) => {
			const url = String(input);
			if (url === "/api/labels" && init?.method === "POST") {
				return Promise.resolve(Response.json({ label: created }));
			}
			if (url === "/api/labels") {
				// Read before the label existed; answers late.
				return new Promise<Response>((resolve) => {
					answerRefresh = () => resolve(Response.json({ labels }));
				});
			}
			if (url.endsWith("/labels") && !init?.method) {
				return Promise.resolve(Response.json({ labels: [] }));
			}
			return Promise.resolve(Response.json({ success: true }));
		});
		renderWithIntl(<ParentWithLabels initial={labels} />);
		act(() => openPopover());
		await waitFor(() => expect(answerRefresh).not.toBeNull());
		await createLabel("Brand new");
		await waitFor(() =>
			expect(latestParentLabels.current).toEqual([...labels, created]),
		);
		await act(async () => {
			answerRefresh?.();
			await Promise.resolve();
		});
		await waitFor(() =>
			expect(screen.queryByText("Loading labels…")).toBeNull(),
		);
		expect(latestParentLabels.current).toEqual([...labels, created]);
		// The conversation keeps the label it was just given.
		expect(screen.getAllByText("Brand new").length).toBeGreaterThan(0);
	});

	it("mergeLabelsById replaces by id and appends new labels", () => {
		const renamed = { ...(labels[0] as ConversationLabel), name: "Renamed" };
		expect(mergeLabelsById(labels, [renamed, created])).toEqual([
			renamed,
			labels[1],
			created,
		]);
	});

	it("ignores stale label responses after switching conversations", async () => {
		vi.useFakeTimers();
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/labels")
				return Promise.resolve(Response.json({ labels }));
			if (url === "/api/conversations/conv-a/labels") {
				return new Promise<Response>((resolve) =>
					setTimeout(() => resolve(Response.json({ labels: [labels[0]] })), 50),
				);
			}
			if (url === "/api/conversations/conv-b/labels") {
				return Promise.resolve(Response.json({ labels: [] }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as typeof fetch;

		const { rerender } = renderWithIntl(
			<LabelPicker conversationId="conv-a" />,
		);

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<LabelPicker conversationId="conv-b" />
			</NextIntlClientProvider>,
		);
		await vi.advanceTimersByTimeAsync(60);

		// conv-a's late response (Urgent attached) arrived after the switch and
		// must be dropped: conv-b shows no active label badge. The only "Urgent"
		// left is the workspace label's option inside the picker list.
		expect(global.fetch).toHaveBeenCalledWith(
			"/api/conversations/conv-a/labels",
			expect.anything(),
		);
		expect(screen.getByText("Follow up")).toBeDefined();
		const urgent = screen.getAllByText("Urgent");
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.closest("button")).not.toBeNull();
	});
});
