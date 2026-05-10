import {
	createAdminClient,
	getSettingsOverview,
	patchBillingSettings,
} from "@repo/database";
import {
	constructStripeWebhookEvent,
	getWebhookSecret,
	type Stripe,
} from "@repo/payments";
import { NextResponse } from "next/server";
import { billingPatchFromOverview } from "@/lib/stripe-billing";

const handledEvents = new Set([
	"checkout.session.completed",
	"customer.subscription.created",
	"customer.subscription.updated",
	"customer.subscription.deleted",
	"invoice.paid",
	"invoice.payment_failed",
]);

const getMetadataWorkspaceId = (
	metadata: Stripe.Metadata | null | undefined,
) => {
	const workspaceId = metadata?.workspace_id ?? metadata?.workspaceId;
	return typeof workspaceId === "string" && workspaceId.trim()
		? workspaceId.trim()
		: null;
};

const getSubscriptionCurrentPeriodEnd = (subscription: Stripe.Subscription) => {
	const currentPeriodEnd = (
		subscription as unknown as {
			current_period_end?: number;
		}
	).current_period_end;
	return typeof currentPeriodEnd === "number"
		? new Date(currentPeriodEnd * 1000).toISOString()
		: "";
};

const getInvoiceUrls = (invoice: Stripe.Invoice) => {
	const loose = invoice as unknown as {
		hosted_invoice_url?: string | null;
		invoice_pdf?: string | null;
	};
	return {
		lastInvoicePdfUrl: loose.invoice_pdf ?? "",
		lastInvoiceUrl: loose.hosted_invoice_url ?? "",
	};
};

const findWorkspaceIdByCustomer = async (customerId: string | null) => {
	if (!customerId) return null;
	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: JSON path filters are not represented in generated Supabase table types.
	const result = await (admin as any)
		.from("workspaces")
		.select("id")
		.eq("metadata->billing->>stripeCustomerId", customerId)
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`find workspace by Stripe customer: ${result.error.message}`,
		);
	}
	return typeof result.data?.id === "string" ? result.data.id : null;
};

const recordWebhookEvent = async (
	event: Stripe.Event,
	workspaceId: string | null,
) => {
	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: stripe_webhook_events was added by a new migration; generated types lag.
	const result = await (admin as any).from("stripe_webhook_events").insert({
		event_id: event.id,
		event_type: event.type,
		workspace_id: workspaceId,
	});
	if (result.error?.code === "23505") {
		return false;
	}
	if (result.error) {
		throw new Error(`record Stripe webhook event: ${result.error.message}`);
	}
	return true;
};

const readRecordedWebhookEventWorkspace = async (eventId: string) => {
	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: stripe_webhook_events was added by a new migration; generated types lag.
	const result = await (admin as any)
		.from("stripe_webhook_events")
		.select("workspace_id")
		.eq("event_id", eventId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read Stripe webhook event: ${result.error.message}`);
	}
	return typeof result.data?.workspace_id === "string"
		? result.data.workspace_id
		: null;
};

const syncSubscription = async (subscription: Stripe.Subscription) => {
	const workspaceId =
		getMetadataWorkspaceId(subscription.metadata) ??
		(await findWorkspaceIdByCustomer(
			typeof subscription.customer === "string"
				? subscription.customer
				: subscription.customer?.id,
		));
	if (!workspaceId) return null;

	const overview = await getSettingsOverview(workspaceId);
	await patchBillingSettings({
		billing: billingPatchFromOverview(overview, {
			billingPortalEnabled: true,
			stripeCustomerId:
				typeof subscription.customer === "string"
					? subscription.customer
					: (subscription.customer?.id ?? overview.billing.stripeCustomerId),
			stripeCurrentPeriodEnd: getSubscriptionCurrentPeriodEnd(subscription),
			stripePriceId:
				subscription.items.data[0]?.price.id ?? overview.billing.stripePriceId,
			stripeSubscriptionId: subscription.id,
			stripeSubscriptionStatus: subscription.status,
		}),
		workspaceId,
	});
	return workspaceId;
};

const syncCheckoutSession = async (session: Stripe.Checkout.Session) => {
	const workspaceId =
		getMetadataWorkspaceId(session.metadata) ??
		session.client_reference_id ??
		null;
	if (!workspaceId) return null;
	const overview = await getSettingsOverview(workspaceId);
	await patchBillingSettings({
		billing: billingPatchFromOverview(overview, {
			billingPortalEnabled: true,
			stripeCustomerId:
				typeof session.customer === "string"
					? session.customer
					: (session.customer?.id ?? overview.billing.stripeCustomerId),
			stripeSubscriptionId:
				typeof session.subscription === "string"
					? session.subscription
					: (session.subscription?.id ?? overview.billing.stripeSubscriptionId),
			stripeSubscriptionStatus:
				overview.billing.stripeSubscriptionStatus || "checkout_completed",
		}),
		workspaceId,
	});
	return workspaceId;
};

const syncInvoice = async (invoice: Stripe.Invoice) => {
	const subscriptionId = (
		invoice as unknown as { subscription?: string | null }
	).subscription;
	const customerId =
		typeof invoice.customer === "string"
			? invoice.customer
			: (invoice.customer?.id ?? null);
	const workspaceId =
		getMetadataWorkspaceId(invoice.metadata) ??
		(await findWorkspaceIdByCustomer(customerId));
	if (!workspaceId) return null;
	const overview = await getSettingsOverview(workspaceId);
	await patchBillingSettings({
		billing: billingPatchFromOverview(overview, {
			...getInvoiceUrls(invoice),
			billingPortalEnabled: true,
			lastInvoiceStatus: invoice.status ?? "",
			stripeCustomerId: customerId ?? overview.billing.stripeCustomerId,
			stripeSubscriptionId:
				subscriptionId ?? overview.billing.stripeSubscriptionId,
		}),
		workspaceId,
	});
	return workspaceId;
};

const dispatchStripeEvent = async (event: Stripe.Event) => {
	switch (event.type) {
		case "checkout.session.completed":
			return syncCheckoutSession(event.data.object as Stripe.Checkout.Session);
		case "customer.subscription.created":
		case "customer.subscription.updated":
		case "customer.subscription.deleted":
			return syncSubscription(event.data.object as Stripe.Subscription);
		case "invoice.paid":
		case "invoice.payment_failed":
			return syncInvoice(event.data.object as Stripe.Invoice);
		default:
			return null;
	}
};

export const POST = async (request: Request) => {
	const signature = request.headers.get("stripe-signature");
	if (!signature) {
		return NextResponse.json(
			{ error: "stripe_signature_missing" },
			{ status: 400 },
		);
	}

	let event: Stripe.Event;
	try {
		event = constructStripeWebhookEvent({
			rawBody: await request.text(),
			signature,
			webhookSecret: getWebhookSecret(),
		});
	} catch (error) {
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "stripe_webhook_invalid",
			},
			{ status: 400 },
		);
	}

	if (!handledEvents.has(event.type)) {
		return NextResponse.json({ received: true, ignored: true });
	}

	try {
		const workspaceId = await dispatchStripeEvent(event);
		const shouldProcess = await recordWebhookEvent(event, workspaceId);
		if (!shouldProcess) {
			const recordedWorkspaceId = await readRecordedWebhookEventWorkspace(
				event.id,
			);
			if (!recordedWorkspaceId && workspaceId) {
				await dispatchStripeEvent(event);
			}
			return NextResponse.json({ duplicate: true, received: true });
		}
		return NextResponse.json({ received: true, workspaceId });
	} catch (error) {
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "stripe_webhook_failed",
			},
			{ status: 500 },
		);
	}
};
