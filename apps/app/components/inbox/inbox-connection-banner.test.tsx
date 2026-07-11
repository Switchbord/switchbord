import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InboxConnectionBanner } from "./inbox-connection-banner";

describe("InboxConnectionBanner", () => {
	it("adds no chrome while connected", () => {
		render(
			<InboxConnectionBanner
				status="connected"
				reconnectingLabel="Reconnecting"
				offlineLabel="Offline"
			/>,
		);

		expect(screen.queryByTestId("inbox-connection-banner")).toBeNull();
	});

	it("shows only a fixed emerald reconnect icon at 90 RPM", () => {
		render(
			<InboxConnectionBanner
				status="reconnecting"
				reconnectingLabel="Reconnecting"
				offlineLabel="Offline"
			/>,
		);

		const indicator = screen.getByTestId("inbox-connection-banner");
		const icon = screen.getByLabelText("Reconnecting");
		expect(indicator.className).toContain("fixed");
		expect(indicator.className).toContain("top-4");
		expect(indicator.className).toContain("right-4");
		expect(icon.getAttribute("class")).toContain("text-emerald-500");
		expect(icon.getAttribute("class")).toContain(
			"animate-[spin_0.666666667s_linear_infinite]",
		);
		expect(icon.getAttribute("class")).toContain("motion-reduce:animate-none");
	});
});
