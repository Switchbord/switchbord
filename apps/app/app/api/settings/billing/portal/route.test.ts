import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const patchBillingSettingsMock = vi.hoisted(() => vi.fn());
const createBillingPortalSessionMock = vi.hoisted(() => vi.fn());
const ensureStripeCustomerMock = vi.hoisted(() => vi.fn());
const requireBillingAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	patchBillingSettings: patchBillingSettingsMock,
}));

vi.mock("@repo/payments", () => ({
	createBillingPortalSession: createBillingPortalSessionMock,
	ensureStripeCustomer: ensureStripeCustomerMock,
	getBillingPortalConfigurationId: () => "bpc_test",
}));

vi.mock("@/lib/settings-auth", () => ({
	requireBillingAccess: requireBillingAccessMock,
}));

const overview = {
	billing: {
		addressLine1: "",
		addressLine2: "",
		billingEmail: "billing@example.com",
		billingInterval: "monthly",
		billingPortalEnabled: false,
		businessName: "Example Ltd",
		city: "",
		country: "",
		invoiceReference: "",
		lastInvoiceStatus: "",
		lastInvoiceUrl: "",
		planName: "Beta",
		postalCode: "",
		purchaseOrderNumber: "",
		region: "",
		stripeCustomerId: "cus_existing",
		stripePriceId: "",
		stripeSubscriptionId: "",
		stripeSubscriptionStatus: "none",
		taxCode: "",
		taxId: "",
	},
	workspace: { name: "Example" },
};

describe("POST /api/settings/billing/portal", () => {
	beforeEach(() => {
		process.env.NEXT_PUBLIC_APP_URL = "https://app.switchbord.test";
		getSettingsOverviewMock.mockResolvedValue(overview);
		patchBillingSettingsMock.mockResolvedValue(undefined);
		createBillingPortalSessionMock.mockResolvedValue({
			url: "https://billing.stripe.test/session",
		});
		ensureStripeCustomerMock.mockResolvedValue({ id: "cus_existing" });
		requireBillingAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
	});

	it("returns users to billing settings with portal return banner marker", async () => {
		const response = await POST();

		expect(response.status).toBe(200);
		expect(createBillingPortalSessionMock).toHaveBeenCalledWith(
			expect.objectContaining({
				returnUrl:
					"https://app.switchbord.test/settings/billing?stripe=portal_return",
			}),
		);
	});
});
