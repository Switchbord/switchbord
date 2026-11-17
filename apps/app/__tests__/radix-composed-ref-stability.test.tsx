/**
 * Regression tests for BORD-1126: the inbox crashed into its error boundary
 * with React error #185 ("Maximum update depth exceeded").
 *
 * Cause: `@radix-ui/react-scroll-area` <= 1.2.12 composed the ScrollArea root
 * ref as `useComposedRefs(forwardedRef, (node) => setScrollArea(node))`. The
 * inline arrow gives the composed ref a new identity on every render. React 19
 * detaches (`null`) and re-attaches (node) a callback ref whose identity
 * changed on every commit, so the state setter re-fires and can loop until
 * #185. Upstream: radix-ui/primitives#3963, fixed by #3967 and #3968.
 */
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { act, cleanup, render } from "@testing-library/react";
import { useCallback, useReducer, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const PARENT_RERENDERS = 5;

describe("design-system ScrollArea composed ref (BORD-1126)", () => {
	afterEach(cleanup);

	it("does not detach and re-attach the root ref when the parent re-renders", () => {
		const refSpy = vi.fn();
		let bump = () => {};

		function Parent() {
			const [count, setCount] = useState(0);
			bump = () => setCount((value) => value + 1);
			// Stable identity (empty deps): any detach comes from ScrollArea itself.
			const ref = useCallback((node: HTMLDivElement | null) => {
				refSpy(node);
			}, []);
			return (
				<ScrollArea ref={ref}>
					<p>render {count}</p>
				</ScrollArea>
			);
		}

		render(<Parent />);
		for (let i = 0; i < PARENT_RERENDERS; i++) {
			act(() => bump());
		}

		const detaches = refSpy.mock.calls.filter(([node]) => node === null);
		expect(detaches).toHaveLength(0);
		expect(refSpy).toHaveBeenCalledTimes(1);
		expect(refSpy.mock.calls[0]?.[0]).toBeInstanceOf(HTMLDivElement);
	});

	it("settles when the parent re-renders on every ref attach (no React #185)", () => {
		let renders = 0;

		function Probe() {
			renders++;
			const [, forceRender] = useReducer((value: number) => value + 1, 0);
			// Same probe as upstream's assertStableComposedRef (radix-ui/primitives#3968).
			const ref = useCallback((node: HTMLDivElement | null) => {
				if (node) {
					forceRender();
				}
			}, []);
			return (
				<ScrollArea ref={ref}>
					<p>content</p>
				</ScrollArea>
			);
		}

		expect(() => render(<Probe />)).not.toThrow();
		expect(renders).toBeLessThan(10);
	});
});
