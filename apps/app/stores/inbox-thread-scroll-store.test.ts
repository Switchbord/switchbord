import { beforeEach, describe, expect, it } from "vitest";
import {
	MAX_REMEMBERED_THREAD_SCROLL_POSITIONS,
	useInboxThreadScrollStore,
} from "./inbox-thread-scroll-store";

const position = (anchorKey: string) => ({
	anchorKey,
	anchorOffset: -12,
	lastSeen: null,
});

beforeEach(() => {
	useInboxThreadScrollStore.setState({ positions: {} });
});

describe("useInboxThreadScrollStore", () => {
	it("remembers and forgets positions per conversation id", () => {
		const store = useInboxThreadScrollStore.getState();
		store.rememberThreadScrollPosition("conv-a", position("m1"));
		store.rememberThreadScrollPosition("conv-b", position("m2"));
		store.forgetThreadScrollPosition("conv-a");
		expect(useInboxThreadScrollStore.getState().positions).toEqual({
			"conv-b": position("m2"),
		});
	});

	it("keeps forget a no-op when nothing is remembered", () => {
		const before = useInboxThreadScrollStore.getState().positions;
		useInboxThreadScrollStore.getState().forgetThreadScrollPosition("missing");
		expect(useInboxThreadScrollStore.getState().positions).toBe(before);
	});

	it("is not persisted to localStorage", () => {
		window.localStorage.clear();
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-a", position("m1"));
		expect(window.localStorage.length).toBe(0);
	});

	it("drops the oldest entries beyond the cap", () => {
		const store = useInboxThreadScrollStore.getState();
		for (
			let index = 0;
			index < MAX_REMEMBERED_THREAD_SCROLL_POSITIONS + 5;
			index += 1
		) {
			store.rememberThreadScrollPosition(`conv-${index}`, position("m"));
		}
		// Re-remembering an old entry makes it the newest one.
		store.rememberThreadScrollPosition("conv-5", position("again"));
		const keys = Object.keys(useInboxThreadScrollStore.getState().positions);
		expect(keys).toHaveLength(MAX_REMEMBERED_THREAD_SCROLL_POSITIONS);
		expect(keys).not.toContain("conv-0");
		expect(keys.at(-1)).toBe("conv-5");
	});
});
