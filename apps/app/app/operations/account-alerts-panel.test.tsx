import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountAlertsPanel } from "./account-alerts-panel";

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: vi.fn(),
	}),
}));

describe("AccountAlertsPanel", () => {
	it("renders alerts table with severity/status/type columns", () => {
		const { container } = render(
			<AccountAlertsPanel
				alerts={[
					{
						id: "alert-1",
						severity: "critical",
						status: "open",
						type: "webhook.failed",
						description: "Webhook failed due to invalid signature",
						createdAt: "2026-04-16T10:00:00.000Z",
					},
				]}
			/>,
		);

		expect(screen.getByText("Account alerts")).toBeDefined();
		expect(screen.getByText("Severity")).toBeDefined();
		expect(screen.getByText("Status")).toBeDefined();
		expect(screen.getByText("Type")).toBeDefined();
		expect(screen.getByText("Description")).toBeDefined();
		expect(screen.getByText("Time")).toBeDefined();
		expect(screen.getByText("webhook.failed")).toBeDefined();
		expect(container).toMatchSnapshot();
	});
});
