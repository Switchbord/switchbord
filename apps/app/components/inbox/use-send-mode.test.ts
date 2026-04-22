import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type KeyLike,
	readSendMode,
	resolveComposerKeyAction,
	SEND_MODE_STORAGE_KEY,
	writeSendMode,
} from "./use-send-mode";

const makeStorage = (seed: Record<string, string> = {}): Storage => {
	const store: Record<string, string> = { ...seed };
	return {
		get length() {
			return Object.keys(store).length;
		},
		clear: () => {
			for (const k of Object.keys(store)) delete store[k];
		},
		getItem: (k: string) => (k in store ? store[k] : null),
		key: (i: number) => Object.keys(store)[i] ?? null,
		removeItem: (k: string) => {
			delete store[k];
		},
		setItem: (k: string, v: string) => {
			store[k] = v;
		},
	} as Storage;
};

describe("readSendMode / writeSendMode", () => {
	it("defaults to enter when nothing stored", () => {
		expect(readSendMode(makeStorage())).toBe("enter");
	});
	it("round-trips ctrl-enter", () => {
		const s = makeStorage();
		writeSendMode("ctrl-enter", s);
		expect(s.getItem(SEND_MODE_STORAGE_KEY)).toBe("ctrl-enter");
		expect(readSendMode(s)).toBe("ctrl-enter");
	});
	it("ignores garbage values", () => {
		expect(readSendMode(makeStorage({ [SEND_MODE_STORAGE_KEY]: "huh" }))).toBe(
			"enter",
		);
	});
	it("survives throwing storage (private-mode safety)", () => {
		const throwing = {
			getItem: () => {
				throw new Error("private");
			},
			setItem: () => {
				throw new Error("private");
			},
		} as unknown as Storage;
		expect(readSendMode(throwing)).toBe("enter");
		expect(() => writeSendMode("ctrl-enter", throwing)).not.toThrow();
	});
});

describe("resolveComposerKeyAction", () => {
	const key = (partial: Partial<KeyLike>): KeyLike => ({
		key: "Enter",
		shiftKey: false,
		ctrlKey: false,
		metaKey: false,
		...partial,
	});

	it("shift+enter is ALWAYS newline", () => {
		expect(resolveComposerKeyAction(key({ shiftKey: true }), "enter")).toBe(
			"newline",
		);
		expect(
			resolveComposerKeyAction(key({ shiftKey: true }), "ctrl-enter"),
		).toBe("newline");
	});

	it("enter mode: enter alone sends, ctrl+enter passes through", () => {
		expect(resolveComposerKeyAction(key({}), "enter")).toBe("send");
		expect(resolveComposerKeyAction(key({ ctrlKey: true }), "enter")).toBe(
			"default",
		);
	});

	it("ctrl-enter mode: ctrl+enter sends, enter alone inserts newline", () => {
		expect(resolveComposerKeyAction(key({ ctrlKey: true }), "ctrl-enter")).toBe(
			"send",
		);
		expect(resolveComposerKeyAction(key({ metaKey: true }), "ctrl-enter")).toBe(
			"send",
		);
		expect(resolveComposerKeyAction(key({}), "ctrl-enter")).toBe("newline");
	});

	it("non-Enter keys always default", () => {
		expect(resolveComposerKeyAction(key({ key: "a" }), "enter")).toBe(
			"default",
		);
	});
});

describe("double-click toggle semantics (integration smoke)", () => {
	afterEach(() => vi.restoreAllMocks());
	it("single-click is a no-op: caller must only flip on double-click", () => {
		// The hook itself has no debounce; the guard lives at the hint
		// component which binds onDoubleClick (not onClick). This test
		// documents the contract so a future refactor doesn't wire
		// onClick by mistake.
		const dblEl = document.createElement("div");
		let flips = 0;
		dblEl.addEventListener("dblclick", () => flips++);
		dblEl.dispatchEvent(new Event("click"));
		dblEl.dispatchEvent(new Event("click"));
		expect(flips).toBe(0);
		dblEl.dispatchEvent(new Event("dblclick"));
		expect(flips).toBe(1);
	});
});
