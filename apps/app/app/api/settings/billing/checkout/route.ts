import { getSettingsOverview, patchBillingSettings } from "@repo/database";
import {
	createSubscriptionCheckoutSession,
	ensureStripeCustomer,
	getDefaultPriceId,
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
	if (
		error.message === "stripe_not_configured" ||
		error.message === "stripe_price_not_configured"
	) {
		return 503;
	}
	if (error.message === "unauthenticated") return 401;
	if (error.message === "forbidden") return 403;
	return 400;
};

export const POST = async () => {
	try {
		const { workspaceId } = await requireBillingAccess();
		const priceId = getDefaultPriceId();
		const overview = await getSettingsOverview(workspaceId);
		const customer = await ensureStripeCustomer({
			billing: toStripeBillingProfile(overview.billing),
			existingCustomerId: overview.billing.stripeCustomerId,
			workspaceId,
			workspaceName: overview.workspace.name,
		});
		const billing = billingPatchFromOverview(overview, {
			billingPortalEnabled: true,
			stripeCustomerId: customer.id,
			stripePriceId: priceId,
		});
		await patchBillingSettings({
			billing,
			workspaceId,
		});
		const session = await createSubscriptionCheckoutSession({
			appUrl: resolveAppUrl(),
			customerId: customer.id,
			priceId,
			workspaceId,
		});

		if (!session.url) {
			return NextResponse.json(
				{ error: "stripe_checkout_url_missing" },
				{ status: 502 },
			);
		}

		return NextResponse.json({ url: session.url });
	} catch (error) {
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "checkout_create_failed",
			},
			{ status: errorStatus(error) },
		);
	}
};
