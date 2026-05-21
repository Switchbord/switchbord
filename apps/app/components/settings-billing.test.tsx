import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingsBillingSection } from "./settings-billing";

const replaceMock = vi.fn();
let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
	useRouter: () => ({ replace: replaceMock }),
	useSearchParams: () => searchParams,
}));

vi.mock("./settings-context", () => ({
	useSettingsOverview: () => ({
		overview: {
			billing: {
				addressLine1: "",
				addressLine2: "",
				billingEmail: "",
				billingInterval: "monthly",
				billingPortalEnabled: false,
				businessName: "",
				city: "",
				country: "",
				invoiceReference: "",
				lastInvoiceStatus: "",
				lastInvoiceUrl: "",
				planName: "",
				postalCode: "",
				purchaseOrderNumber: "",
				region: "",
				stripeCustomerId: "",
				stripePriceId: "",
				stripeSubscriptionId: "",
				stripeSubscriptionStatus: "none",
				taxCode: "",
				taxId: "",
			},
			workspace: { name: "Test workspace" },
		},
		setOverview: vi.fn(),
	}),
}));

describe("SettingsBillingSection", () => {
	it("cleans Stripe return parameters while preserving unrelated query params", async () => {
		searchParams = new URLSearchParams(
			"stripe=checkout_success&session_id=cs_test_123&tab=billing",
		);
		replaceMock.mockClear();
		window.history.pushState(
			{},
			"",
			"/settings/billing?stripe=checkout_success&session_id=cs_test_123&tab=billing",
		);

		render(<SettingsBillingSection />);

		expect(screen.getByText(/Subscription activated/)).toBeTruthy();
		await waitFor(() =>
			expect(replaceMock).toHaveBeenCalledWith("/settings/billing?tab=billing"),
		);
	});
});
