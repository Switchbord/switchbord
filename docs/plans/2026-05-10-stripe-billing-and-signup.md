# Stripe Billing and Public Beta Signup Implementation Plan

> For Hermes: Use subagent-driven-development where scopes are independent, but keep final integration and guarded commit in the controller session.

Goal: Wire Switchbord for Stripe-backed SaaS billing while reducing public-beta signup friction: invited operators provide first/last name during account creation, and new workspace owners complete corporate billing details inside Settings > Billing before launching paid billing.

Architecture: Use Stripe Billing APIs + Stripe-hosted Checkout and Customer Portal. Keep sensitive payment method and invoice UI in Stripe; store only workspace-scoped billing identity, Stripe object IDs, and sync status in Supabase. Keep owner registration light: workspace creation remains name/timezone only; legal/tax/billing details move to Settings > Billing.

Tech stack: Next.js 16 app router, Supabase, @repo/payments with stripe-node, @repo/database adapters, Vitest/Testing Library, pnpm/turbo.

Docs reviewed:
- Stripe recommends Billing APIs with Checkout for SaaS recurring revenue, instead of direct PaymentIntent integrations.
- Checkout sessions for subscriptions support `mode: "subscription"`, `customer`, recurring Price IDs, `success_url`, `cancel_url`, `client_reference_id`, `metadata`, `subscription_data.metadata`, `billing_address_collection`, `tax_id_collection.enabled`, `automatic_tax.enabled`, and `customer_update: { name: "auto", address: "auto" }`.
- Billing Portal sessions are created via `/v1/billing_portal/sessions` with `customer` and `return_url`; sessions are short-lived and must be created on demand.
- Customer Portal configuration can enable customer updates (`email`, `tax_id`) and invoice history so customers can manage billing details, subscriptions, payment methods, and view/download invoices in Stripe-hosted UI.
- Webhooks must verify raw request bodies using `stripe.webhooks.constructEvent(rawBody, stripe-signature, STRIPE_WEBHOOK_SECRET)`. Handle at least `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`.

Non-goals / corrections:
- Do not collect card details, bank data, or full invoice downloads inside Switchbord. Use Stripe Checkout/Portal for PCI scope reduction and invoice downloads.
- Do not require business name/tax/address at initial workspace signup. This is too much friction for public beta; collect it in billing settings and/or Stripe Checkout/Portal.
- Do not build custom invoice rendering yet. Stripe-hosted invoice history is enough for beta.

Task 1: Package/workspace Stripe baseline

Objective: Make existing `packages/payments` an actual workspace package and add missing billing env keys.

Files:
- Modify: `pnpm-workspace.yaml`
- Modify: root `package.json` workspaces array if still maintained in parallel
- Modify: `apps/app/package.json` add `@repo/payments: workspace:*`
- Modify: `packages/payments/keys.ts`
- Modify: `packages/payments/index.ts`

Steps:
1. Add `packages/payments` to pnpm workspace and root workspaces list.
2. Add app dependency on `@repo/payments` so route handlers can import the package.
3. Extend payments env schema:
   - `STRIPE_SECRET_KEY` optional starts with `sk_`
   - `STRIPE_WEBHOOK_SECRET` optional starts with `whsec_`
   - `STRIPE_DEFAULT_PRICE_ID` optional starts with `price_`
   - `STRIPE_BILLING_PORTAL_CONFIGURATION_ID` optional starts with `bpc_`
4. Export helpers from payments package:
   - `getStripeOrThrow()` -> throws `stripe_not_configured`
   - `getDefaultPriceId()` -> throws `stripe_price_not_configured`
   - `getBillingPortalConfigurationId()` optional
   - existing `stripe` singleton remains optional for tests/missing env.
5. Run `pnpm install` after package.json/workspace changes.

Task 2: Billing data model

Objective: Persist Stripe IDs and corporate billing identity in workspace metadata for beta, with a migration documenting keys and indexes where possible.

Files:
- Modify: `packages/domain/src/types.ts`
- Modify: `packages/domain/src/mock-data.ts`
- Modify: `packages/database/src/adapters/workspaces.ts`
- Modify: `apps/app/lib/settings-schemas.ts`
- Create: `supabase/migrations/YYYYMMDDHHMMSS_workspace_billing_profile.sql`

BillingSettings shape:
- existing: `planName`, `billingEmail`, `billingInterval`, `invoiceReference`, `purchaseOrderNumber`, `taxId`
- add: `businessName`, `taxCode`, `addressLine1`, `addressLine2`, `city`, `region`, `postalCode`, `country`, `stripeCustomerId`, `stripeSubscriptionId`, `stripeSubscriptionStatus`, `stripePriceId`, `stripeCurrentPeriodEnd`, `lastInvoiceUrl`, `lastInvoicePdfUrl`, `lastInvoiceStatus`, `billingPortalEnabled`

Validation:
- Required for save: billingEmail, country max 2 if present, businessName max 160, address fields max 160/80/32, tax fields max 64.
- Allow most corporate fields blank to avoid friction.

Migration:
- Add comments on `workspaces.metadata->billing` keys and optional expression indexes for `stripeCustomerId` if safe.
- Do not move to a new table unless implementation proves metadata is insufficient. For beta, metadata keeps scope contained.

Task 3: Stripe service functions in @repo/payments

Objective: Centralize Stripe object creation and webhook mapping.

Files:
- Create/modify in `packages/payments/src` or root package files depending package convention.
- Export from `packages/payments/index.ts`.

Functions:
- `ensureStripeCustomer({ existingCustomerId, workspaceId, workspaceName, billingEmail, billing })`
  - If existing ID present, update customer name/email/address/metadata and return ID.
  - Else create customer with metadata `{ workspace_id: workspaceId }` and return ID.
  - Put businessName/workspaceName in `name`; billing email in `email`; tax code can be stored in metadata, not blindly as a Stripe Tax ID because type/country validation is complex.
- `createSubscriptionCheckoutSession({ customerId, workspaceId, priceId, appUrl })`
  - mode subscription, line_items price quantity 1, success/cancel URLs under `/settings/billing`, `client_reference_id: workspaceId`, metadata and subscription_data.metadata include workspace ID, automatic_tax enabled, billing_address_collection required/auto, tax_id_collection enabled, customer_update name/address auto, allow_promotion_codes true.
- `createBillingPortalSession({ customerId, returnUrl, configurationId? })`.
- `constructStripeWebhookEvent({ rawBody, signature, webhookSecret })`.

Task 4: App API routes

Objective: Add authenticated billing actions and webhook sync.

Files:
- Create: `apps/app/app/api/settings/billing/checkout/route.ts`
- Create: `apps/app/app/api/settings/billing/portal/route.ts`
- Create: `apps/app/app/api/webhooks/stripe/route.ts`
- Modify: `apps/app/app/api/settings/billing/route.ts`
- Modify: `apps/app/next.config.ts` if CSP needs Stripe portal/checkout connect/frame changes (likely redirect-only, no frame needed).

Checkout route:
- Require billing access.
- Read current SettingsOverview for workspace.
- Ensure customer in Stripe and persist `stripeCustomerId` if newly created or updated.
- Create Checkout session using configured price ID.
- Return `{ url }`; never expose secret keys.
- Missing env returns 503 with `stripe_not_configured` or `stripe_price_not_configured`.

Portal route:
- Require billing access.
- Ensure/lookup customer ID.
- Create short-lived portal session on demand.
- Return `{ url }`.
- Missing customer should create customer from billing profile first, then portal.

Webhook route:
- Read raw text body before JSON parsing.
- Verify `stripe-signature` with `STRIPE_WEBHOOK_SECRET`.
- Idempotently handle duplicate event IDs with a `stripe_webhook_events` metadata log or table if added; at minimum Stripe event replay should be safe because updates are set-by-ID/status.
- Map event to workspace via metadata.workspace_id, client_reference_id, or customer lookup.
- Update workspace billing metadata with customer/subscription/price/status/current period end/latest invoice hosted_invoice_url/invoice_pdf/status.

Task 5: Invited operator signup first/last names

Objective: For regular users arriving from team invite sign-up, collect first and last names and persist them.

Files:
- Modify: `packages/auth/components/sign-up.tsx`
- Modify: `apps/app/app/(unauthenticated)/sign-up/[[...sign-up]]/page.tsx`
- Modify: `apps/app/messages/en.json` and other locales or defaults as needed
- Modify: `apps/app/__tests__/sign-up.test.tsx`
- Modify: `apps/app/app/api/workspace/members/accept/route.ts`
- Modify: `packages/database/src/adapters/members.ts`
- Modify: `packages/database/src/impl.ts`

Implementation:
- Detect invite signup by `nextPath.startsWith('/invite/')` or presence of `email` + invite next param.
- Show first/last name fields only for invite sign-up (or all signup if UX still clean). User explicitly requested regular invited users, so scope to invite flow.
- Require firstName/lastName when invite flow is true.
- Pass Supabase `options.data` with `first_name`, `last_name`, and `full_name`.
- On explicit invite accept route, read auth user metadata and update `workspace_members.first_name/last_name` after accepting invite.
- Also update auto-accept matching-email flow in `resolveOperatorWorkspaceAccess` if feasible, so confirmed users who bypass invite page still carry names from metadata.

Tests:
- Sign-up invite page renders first/last fields and calls Supabase with `options.data`.
- Non-invite signup does not require/display name fields unless product decision changes.
- Accept invite route/database adapter persists first/last names into membership.

Task 6: Billing settings UI

Objective: Replace placeholder billing page with a public-beta-ready billing profile and Stripe actions.

Files:
- Modify: `apps/app/components/settings-billing.tsx`
- Maybe modify: `apps/app/messages/en.json` once UI text is settled.

UI sections:
1. Current plan/status card: plan, interval, subscription status, last invoice status/link if available.
2. Corporate billing profile: business name, tax code/ID, billing email, address line 1/2, city, region, postal code, country, invoice ref, PO number.
3. Stripe actions: start/manage subscription via Checkout, open secure billing portal, explanatory copy that payment methods and invoice downloads are handled by Stripe.
4. Security/friction copy: no card data is stored by Switchbord; use portal for tax IDs/invoices/payment methods.

Behavior:
- Save profile via existing `/api/settings/billing` route.
- Checkout/portal buttons POST to routes and redirect `window.location.href = body.url`.
- Disable Stripe buttons with friendly message if env missing (route returns 503).

Task 7: Verification and adversarial review

Commands:
- `pnpm install` because workspace/package deps changed.
- `pnpm --filter @repo/payments typecheck`
- `pnpm --filter @repo/domain typecheck`
- `pnpm --filter @repo/database typecheck`
- `pnpm --filter app test -- sign-up` or exact Vitest file
- `pnpm --filter app typecheck`
- `npx biome check --write <changed files>`

Adversarial checks:
- No Stripe secret key exposed client-side.
- Webhook uses raw body and verifies signature before trusting payload.
- Billing routes require owner/billing role; consider whether admin should manage billing. Current code allows owner+billing only; user said owners, not admins. Keep this conservative unless product decides otherwise.
- No card/tax document storage in DB; only Stripe IDs/status/URLs.
- Invite names cannot be spoofed for another user; only current auth metadata is read by server.
- Missing Stripe env produces controlled 503, not 500.
- No hardcoded live price IDs/secrets.

Deployment notes:
- Never run `vercel deploy`; push via git only.
- Configure Preview/Production env vars in Vercel/Supabase separately: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_DEFAULT_PRICE_ID`, optional `STRIPE_BILLING_PORTAL_CONFIGURATION_ID`.
- Stripe webhook endpoint: `https://app.switchbord.ai/api/webhooks/stripe` (or preview URL for preview). Events: checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed.
