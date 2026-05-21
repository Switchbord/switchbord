import { getSettingsOverview, patchBillingSettings } from "@repo/database";
import {
	createBillingPortalSession,
	ensureStripeCustomer,
	getBillingPortalConfigurationId,
} from "@repo/payments";
import { NextResponse } from "next/server";
import { requireBillingAccess } from "@/lib/settings-auth";
import {
	billingPatchFromOverview,
	resolveAppUrl,
	toStripeBillingProfile,
} from "@/lib/stripe-billing";

const errorStatus = (error: unknown) => {
	if (!(error instanceof Error)) return 400;
	if (error.message === "stripe_not_configured") return 503;
	if (error.message === "unauthenticated") return 401;
	if (error.message === "forbidden") return 403;
	return 400;
};

export const POST = async () => {
	try {
		const { workspaceId } = await requireBillingAccess();
		const overview = await getSettingsOverview(workspaceId);
		const customer = await ensureStripeCustomer({
			billing: toStripeBillingProfile(overview.billing),
			existingCustomerId: overview.billing.stripeCustomerId,
			workspaceId,
			workspaceName: overview.workspace.name,
		});
		await patchBillingSettings({
			billing: billingPatchFromOverview(overview, {
				billingPortalEnabled: true,
				stripeCustomerId: customer.id,
			}),
			workspaceId,
		});
		const session = await createBillingPortalSession({
			configurationId: getBillingPortalConfigurationId(),
			customerId: customer.id,
			returnUrl: `${resolveAppUrl().replace(/\/$/, "")}/settings/billing?stripe=portal_return`,
		});

		return NextResponse.json({ url: session.url });
	} catch (error) {
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "portal_create_failed",
			},
			{ status: errorStatus(error) },
		);
	}
};
