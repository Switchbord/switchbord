import "server-only";
import Stripe from "stripe";
import { keys } from "./keys";

const { STRIPE_SECRET_KEY } = keys();

export const stripe = STRIPE_SECRET_KEY
	? new Stripe(STRIPE_SECRET_KEY, {
			apiVersion: "2026-02-25.clover",
		})
	: undefined;

export const getStripeOrThrow = (): Stripe => {
	if (!stripe) {
		throw new Error("stripe_not_configured");
	}
	return stripe;
};

export const getDefaultPriceId = (): string => {
	const { STRIPE_DEFAULT_PRICE_ID } = keys();
	if (!STRIPE_DEFAULT_PRICE_ID) {
		throw new Error("stripe_price_not_configured");
	}
	return STRIPE_DEFAULT_PRICE_ID;
};

export const getWebhookSecret = (): string => {
	const { STRIPE_WEBHOOK_SECRET } = keys();
	if (!STRIPE_WEBHOOK_SECRET) {
		throw new Error("stripe_webhook_not_configured");
	}
	return STRIPE_WEBHOOK_SECRET;
};

export const getBillingPortalConfigurationId = (): string | undefined => {
	const { STRIPE_BILLING_PORTAL_CONFIGURATION_ID } = keys();
	return STRIPE_BILLING_PORTAL_CONFIGURATION_ID;
};

export type StripeBillingProfile = {
	readonly businessName?: string;
	readonly billingEmail?: string;
	readonly taxId?: string;
	readonly taxCode?: string;
	readonly addressLine1?: string;
	readonly addressLine2?: string;
	readonly city?: string;
	readonly region?: string;
	readonly postalCode?: string;
	readonly country?: string;
	readonly invoiceReference?: string;
	readonly purchaseOrderNumber?: string;
};

const compactRecord = (input: Record<string, string | undefined>) =>
	Object.fromEntries(
		Object.entries(input).filter(([, value]) => Boolean(value?.trim())),
	) as Record<string, string>;

const normalizeOptionalString = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
};

const toCustomerAddress = (billing: StripeBillingProfile) => {
	const country = normalizeOptionalString(billing.country)?.toUpperCase();
	const address = {
		line1: normalizeOptionalString(billing.addressLine1),
		line2: normalizeOptionalString(billing.addressLine2),
		city: normalizeOptionalString(billing.city),
		state: normalizeOptionalString(billing.region),
		postal_code: normalizeOptionalString(billing.postalCode),
		country: country && /^[A-Z]{2}$/.test(country) ? country : undefined,
	};
	return Object.values(address).some(Boolean) ? address : undefined;
};

const toCustomerMetadata = (input: {
	readonly workspaceId: string;
	readonly billing: StripeBillingProfile;
}) =>
	compactRecord({
		workspace_id: input.workspaceId,
		tax_id: normalizeOptionalString(input.billing.taxId),
		tax_code: normalizeOptionalString(input.billing.taxCode),
		invoice_reference: normalizeOptionalString(input.billing.invoiceReference),
		purchase_order_number: normalizeOptionalString(
			input.billing.purchaseOrderNumber,
		),
	});

export type EnsureStripeCustomerInput = {
	readonly existingCustomerId?: string | null;
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly billing: StripeBillingProfile;
};

export const ensureStripeCustomer = async ({
	existingCustomerId,
	workspaceId,
	workspaceName,
	billing,
}: EnsureStripeCustomerInput): Promise<Stripe.Customer> => {
	const stripeClient = getStripeOrThrow();
	const name =
		normalizeOptionalString(billing.businessName) ??
		normalizeOptionalString(workspaceName) ??
		workspaceId;
	const email = normalizeOptionalString(billing.billingEmail);
	const address = toCustomerAddress(billing);
	const metadata = toCustomerMetadata({ workspaceId, billing });

	if (existingCustomerId) {
		try {
			return await stripeClient.customers.update(existingCustomerId, {
				address,
				email,
				metadata,
				name,
			});
		} catch (error) {
			const code =
				error instanceof Stripe.errors.StripeError ? error.code : undefined;
			if (code !== "resource_missing") {
				throw error;
			}
		}
	}

	return stripeClient.customers.create({
		address,
		email,
		metadata,
		name,
	});
};

export type CreateSubscriptionCheckoutSessionInput = {
	readonly appUrl: string;
	readonly customerId: string;
	readonly priceId: string;
	readonly workspaceId: string;
};

export const createSubscriptionCheckoutSession = async ({
	appUrl,
	customerId,
	priceId,
	workspaceId,
}: CreateSubscriptionCheckoutSessionInput): Promise<Stripe.Checkout.Session> => {
	const stripeClient = getStripeOrThrow();
	const baseUrl = appUrl.replace(/\/$/, "");

	return stripeClient.checkout.sessions.create({
		allow_promotion_codes: true,
		automatic_tax: { enabled: true },
		billing_address_collection: "required",
		client_reference_id: workspaceId,
		customer: customerId,
		customer_update: {
			address: "auto",
			name: "auto",
		},
		line_items: [{ price: priceId, quantity: 1 }],
		metadata: { workspace_id: workspaceId },
		mode: "subscription",
		success_url: `${baseUrl}/settings/billing?stripe=checkout_success&session_id={CHECKOUT_SESSION_ID}`,
		cancel_url: `${baseUrl}/settings/billing?stripe=checkout_cancelled`,
		subscription_data: {
			metadata: { workspace_id: workspaceId },
		},
		tax_id_collection: { enabled: true },
	});
};

export type CreateBillingPortalSessionInput = {
	readonly configurationId?: string;
	readonly customerId: string;
	readonly returnUrl: string;
};

export const createBillingPortalSession = async ({
	configurationId,
	customerId,
	returnUrl,
}: CreateBillingPortalSessionInput): Promise<Stripe.BillingPortal.Session> => {
	const stripeClient = getStripeOrThrow();
	return stripeClient.billingPortal.sessions.create({
		configuration: configurationId,
		customer: customerId,
		return_url: returnUrl,
	});
};

export const constructStripeWebhookEvent = ({
	rawBody,
	signature,
	webhookSecret,
}: {
	readonly rawBody: string | Buffer;
	readonly signature: string;
	readonly webhookSecret: string;
}): Stripe.Event => {
	const stripeClient = getStripeOrThrow();
	return stripeClient.webhooks.constructEvent(
		rawBody,
		signature,
		webhookSecret,
	);
};

export type { Stripe } from "stripe";
