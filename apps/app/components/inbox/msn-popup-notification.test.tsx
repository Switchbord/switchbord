import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MsnPopupNotificationCard } from "./msn-popup-notification";

// Regression coverage for positioning the new-message popup notification.
// It used to render bottom-right, which sits directly under the /inbox
// composer's Send button (bottom-right of the floating composer bubble —
// see the v0.18.54 "floating composer" changelog entry). During a campaign
// send or any high-volume inbound wave, a fresh popup could reappear right
// as the operator reaches for Send, forcing them into a race against
// dismissing the toast to click the actual button underneath it. Moved to
// top-right, matching where notification affordances conventionally live
// and clear of the composer entirely.
describe("MsnPopupNotificationCard", () => {
	// The card's next/link keeps rendering after its test (jsdom has no
	// IntersectionObserver). Left mounted, that work threw "window is not
	// defined" once the file's jsdom environment was torn down (main CI).
	afterEach(cleanup);

	it("renders null when there is no notification", () => {
		const { container } = render(
			<MsnPopupNotificationCard notification={null} onDismiss={vi.fn()} />,
		);
		expect(container.firstChild).toBeNull();
	});

	it("anchors to the top-right of the viewport, not bottom-right", () => {
		const { container } = render(
			<MsnPopupNotificationCard
				notification={{
					id: "notif-1",
					conversationId: "conv-1",
					title: "Maria",
					body: "Ciao, ho una domanda",
					href: "/inbox?conversationId=conv-1",
				}}
				onDismiss={vi.fn()}
			/>,
		);
		const root = container.firstChild as HTMLElement;
		expect(root).not.toBeNull();
		expect(root.className).toContain("top-4");
		expect(root.className).toContain("right-4");
		expect(root.className).not.toContain("bottom-4");
		// Responsive breakpoint variant follows the same corner.
		expect(root.className).toContain("sm:top-6");
		expect(root.className).toContain("sm:right-6");
		expect(root.className).not.toContain("sm:bottom-6");
	});
});
