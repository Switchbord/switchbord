import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerAutoPause } from "./use-composer-auto-pause";

// BORD-1001: typing in the composer must flip the conversation to Paused with
// the same PATCH + lifecycle the Pause Robot button issues, without ever
// touching the operator's composer text.

type ChangeCall = {
	conversationId: string;
	next: string | null;
	meta?: {
		readonly source?: string;
		readonly preserveComposer?: boolean;
	};
};

const setup = ({
	enabled = true,
	paused = false,
}: {
	enabled?: boolean;
	paused?: boolean;
} = {}) => {
	const calls: ChangeCall[] = [];
	const pausedRef = { current: paused };
	const hook = renderHook(() =>
		useComposerAutoPause({
			enabled,
			onChange: (conversationId, next, meta) => {
				calls.push({ conversationId, next, meta });
			},
			isPaused: () => pausedRef.current,
		}),
	);
	return { ...hook, calls, pausedRef };
};

const flush = async () => {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
};

describe("useComposerAutoPause", () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		fetchMock = vi.fn(async () => ({
			ok: true,
			json: async () => ({ ok: true }),
		}));
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("PATCHes pause_robot infinity on the first keystroke", async () => {
		const { result, calls } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "H");
		});
		await flush();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("/api/inbox/conversations/conv-1/actions");
		expect(init.method).toBe("PATCH");
		expect(JSON.parse(String(init.body))).toEqual({
			action: "pause_robot",
			robotPauseUntil: "infinity",
		});
		// Optimistic then confirmed — same lifecycle as the button.
		expect(calls.map((c) => c.meta?.source)).toEqual([
			"optimistic",
			"confirmed",
		]);
		expect(calls.every((c) => c.next === "infinity")).toBe(true);
	});

	it("always marks preserveComposer so the operator's text is never wiped", async () => {
		const { result, calls } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "Ciao");
		});
		await flush();
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every((c) => c.meta?.preserveComposer === true)).toBe(true);
	});

	it("fires once per typing episode, not per keystroke", async () => {
		const { result } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "C");
			result.current.notifyComposerTyping("conv-1", "Ci");
			result.current.notifyComposerTyping("conv-1", "Cia");
			result.current.notifyComposerTyping("conv-1", "Ciao");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does nothing for empty / whitespace-only input", async () => {
		const { result, calls } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "");
			result.current.notifyComposerTyping("conv-1", "   \n\t");
		});
		await flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(calls).toHaveLength(0);
	});

	it("does nothing when the conversation is already paused", async () => {
		const { result, calls } = setup({ paused: true });
		act(() => {
			result.current.notifyComposerTyping("conv-1", "already paused");
		});
		await flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(calls).toHaveLength(0);
	});

	it("does nothing when GB-Agent access is not allowed", async () => {
		const { result, calls } = setup({ enabled: false });
		act(() => {
			result.current.notifyComposerTyping("conv-1", "typing");
		});
		await flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(calls).toHaveLength(0);
	});

	it("rolls back and re-arms when the PATCH fails", async () => {
		fetchMock.mockImplementation(async () => ({
			ok: false,
			json: async () => ({ error: "update_failed" }),
		}));
		const { result, calls } = setup();

		act(() => {
			result.current.notifyComposerTyping("conv-1", "first");
		});
		await flush();

		expect(calls.map((c) => c.meta?.source)).toEqual([
			"optimistic",
			"rollback",
		]);
		// Rollback restores the un-paused value so the UI does not lie.
		expect(calls[1]?.next).toBeNull();

		// Un-latched: the next keystroke retries rather than leaving the robot armed.
		act(() => {
			result.current.notifyComposerTyping("conv-1", "second");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("an explicit unpause is not immediately undone by further typing", async () => {
		const { result, pausedRef } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "typing");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// Operator clicks Unpause while their text is still in the composer.
		pausedRef.current = false;
		act(() => {
			result.current.notifyComposerTyping("conv-1", "typing more");
		});
		await flush();
		// Still one PATCH — otherwise Unpause would be useless mid-episode.
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("re-arms after the composer is emptied (send / clear)", async () => {
		const { result } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "first message");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// Composer emptied by send → episode over.
		act(() => {
			result.current.resetComposerAutoPause("conv-1");
		});
		act(() => {
			result.current.notifyComposerTyping("conv-1", "second message");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("emptying the composer via notifyComposerTyping also re-arms", async () => {
		const { result } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "typed");
		});
		await flush();
		act(() => {
			// Operator selects-all + deletes.
			result.current.notifyComposerTyping("conv-1", "");
		});
		act(() => {
			result.current.notifyComposerTyping("conv-1", "typed again");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("latches per conversation — typing in one does not silence another", async () => {
		const { result } = setup();
		act(() => {
			result.current.notifyComposerTyping("conv-1", "hello");
			result.current.notifyComposerTyping("conv-2", "hello");
		});
		await flush();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const urls = fetchMock.mock.calls.map((c) => c[0]);
		expect(urls).toContain("/api/inbox/conversations/conv-1/actions");
		expect(urls).toContain("/api/inbox/conversations/conv-2/actions");
	});

	it("ignores an empty conversation id", async () => {
		const { result } = setup();
		act(() => {
			result.current.notifyComposerTyping("", "typing");
		});
		await flush();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
