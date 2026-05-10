import type { BillingSettings, SettingsOverview } from "@repo/domain";
import type { StripeBillingProfile } from "@repo/payments";

export const resolveAppUrl = () => {
	const raw =
		process.env.NEXT_PUBLIC_APP_URL ??
		process.env.VERCEL_PROJECT_PRODUCTION_URL ??
		process.env.VERCEL_URL ??
		"http://localhost:3000";
	return raw.startsWith("http") ? raw : `https://${raw}`;
};

export const toStripeBillingProfile = (
	billing: BillingSettings,
): StripeBillingProfile => ({
	addressLine1: billing.addressLine1,
	addressLine2: billing.addressLine2,
	billingEmail: billing.billingEmail,
	businessName: billing.businessName,
	city: billing.city,
	country: billing.country,
	invoiceReference: billing.invoiceReference,
	postalCode: billing.postalCode,
	purchaseOrderNumber: billing.purchaseOrderNumber,
	region: billing.region,
	taxCode: billing.taxCode,
	taxId: billing.taxId,
});

export const subscriptionStatusLabel = (status: string) => {
	switch (status) {
		case "active":
			return "Active";
		case "trialing":
			return "Trialing";
		case "past_due":
			return "Past due";
		case "canceled":
			return "Canceled";
		case "unpaid":
			return "Unpaid";
		case "incomplete":
			return "Incomplete";
		case "not_started":
		case "":
			return "Not started";
		default:
			return status.replace(/_/g, " ");
	}
};

export const billingPatchFromOverview = (
	overview: SettingsOverview,
	patch: Partial<BillingSettings>,
): BillingSettings => ({
	...overview.billing,
	...patch,
});
