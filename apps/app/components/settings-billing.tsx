"use client";

import {
	Alert,
	AlertDescription,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type { BillingSettings, SettingsOverview } from "@repo/domain";
import {
	ExternalLinkIcon,
	FileTextIcon,
	ShieldCheckIcon,
	XIcon,
} from "lucide-react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import {
	type Dispatch,
	type FormEvent,
	type SetStateAction,
	useEffect,
	useState,
	useTransition,
} from "react";
import { subscriptionStatusLabel } from "@/lib/stripe-billing";
import { useSettingsOverview } from "./settings-context";

type StripeParam = "checkout_success" | "checkout_cancelled" | "portal_return";

type BannerConfig = {
	readonly message: string;
	readonly className: string;
};

const BANNER_CONFIG: Record<StripeParam, BannerConfig> = {
	checkout_success: {
		message:
			"Subscription activated — your workspace is now on the Beta plan. Invoices will appear below.",
		className:
			"border-emerald-500/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200",
	},
	checkout_cancelled: {
		message: "Checkout was cancelled. Your subscription has not changed.",
		className:
			"border-yellow-500/40 bg-yellow-50 text-yellow-900 dark:bg-yellow-950/30 dark:text-yellow-200",
	},
	portal_return: {
		message:
			"You've returned from the billing portal. Changes may take a moment to appear.",
		className: "border-border/70 bg-muted/40 text-muted-foreground",
	},
};

const isStripeParam = (value: string | null): value is StripeParam =>
	value === "checkout_success" ||
	value === "checkout_cancelled" ||
	value === "portal_return";

const StripeReturnBanner = () => {
	const searchParams = useSearchParams();
	const router = useRouter();
	// Capture the initial param in state so it survives the URL-cleanup re-render.
	// router.replace() updates searchParams (validParam → null) before the user
	// can read or dismiss the banner — freezing the initial value prevents that.
	const [frozenParam] = useState<StripeParam | null>(() => {
		const value = searchParams.get("stripe");
		return isStripeParam(value) ? value : null;
	});
	const [dismissed, setDismissed] = useState(false);

	useEffect(() => {
		if (!frozenParam) return;
		const url = new URL(window.location.href);
		url.searchParams.delete("stripe");
		url.searchParams.delete("session_id");
		router.replace((url.pathname + (url.search || "")) as Route);
	}, [frozenParam, router]);

	if (!frozenParam || dismissed) return null;

	const config = BANNER_CONFIG[frozenParam];

	return (
		<Alert className={config.className}>
			<AlertDescription className="flex items-center justify-between gap-3 text-current">
				<span>{config.message}</span>
				<button
					aria-label="Dismiss"
					className="shrink-0 opacity-70 hover:opacity-100 transition-opacity"
					onClick={() => setDismissed(true)}
					type="button"
				>
					<XIcon className="size-4" />
				</button>
			</AlertDescription>
		</Alert>
	);
};

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

type RedirectState = {
	readonly kind: "idle" | "loading" | "error";
	readonly message?: string;
};

const saveMessageClassName = (status: SaveState | RedirectState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SaveStatus = ({ status }: { status: SaveState | RedirectState }) => {
	if (status.kind === "idle") return null;
	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

const updateField = <Key extends keyof BillingSettings>(
	setter: Dispatch<SetStateAction<BillingSettings>>,
	key: Key,
	value: BillingSettings[Key],
) => setter((current) => ({ ...current, [key]: value }));

const redirectToStripe = async (
	path: string,
	setStatus: Dispatch<SetStateAction<RedirectState>>,
) => {
	setStatus({ kind: "loading", message: "Opening Stripe…" });
	try {
		const response = await fetch(path, { method: "POST" });
		const body = (await response.json()) as { error?: string; url?: string };
		if (!response.ok || !body.url) {
			throw new Error(body.error ?? "stripe_redirect_failed");
		}
		window.location.href = body.url;
	} catch (error) {
		setStatus({
			kind: "error",
			message:
				error instanceof Error ? error.message : "Stripe is unavailable.",
		});
	}
};

export const SettingsBillingSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const [billingForm, setBillingForm] = useState(overview.billing);
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [stripeStatus, setStripeStatus] = useState<RedirectState>({
		kind: "idle",
	});
	const stripeActionLoading = stripeStatus.kind === "loading";
	const [, startTransition] = useTransition();

	const handleBillingSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		startTransition(() => {
			void fetch("/api/settings/billing", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(billingForm),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					setOverview(body.overview);
					setBillingForm(body.overview.billing);
					setSaveStatus({
						kind: "saved",
						message: "Billing settings updated.",
					});
				})
				.catch((error) => {
					setSaveStatus({
						kind: "error",
						message:
							error instanceof Error ? error.message : "Something went wrong.",
					});
				});
		});
	};

	const status = overview.billing.stripeSubscriptionStatus;
	const hasCustomer = Boolean(overview.billing.stripeCustomerId);

	return (
		<div className="mx-auto w-full max-w-5xl space-y-6">
			<StripeReturnBanner />
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
						<div>
							<CardTitle className="text-base font-semibold tracking-tight">
								SaaS billing
							</CardTitle>
							<CardDescription>
								Manage subscription status, billing identity, tax details,
								payment methods, and invoices for this workspace.
							</CardDescription>
						</div>
						<Badge variant={status === "active" ? "secondary" : "outline"}>
							{subscriptionStatusLabel(status)}
						</Badge>
					</div>
				</CardHeader>
				<CardContent className="grid gap-4 md:grid-cols-3">
					<div className="rounded-lg border border-border/70 p-4">
						<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Plan
						</p>
						<p className="mt-1 text-sm font-medium">
							{overview.billing.planName}
						</p>
						<p className="text-xs text-muted-foreground">
							{overview.billing.billingInterval === "annual"
								? "Annual billing"
								: "Monthly billing"}
						</p>
					</div>
					<div className="rounded-lg border border-border/70 p-4">
						<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Stripe customer
						</p>
						<p className="mt-1 break-all text-sm font-medium">
							{overview.billing.stripeCustomerId || "Not created yet"}
						</p>
						<p className="text-xs text-muted-foreground">
							{hasCustomer
								? "Customer is linked to this workspace."
								: "Created automatically when Checkout or Portal opens."}
						</p>
					</div>
					<div className="rounded-lg border border-border/70 p-4">
						<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Latest invoice
						</p>
						<p className="mt-1 text-sm font-medium">
							{overview.billing.lastInvoiceStatus || "No invoice yet"}
						</p>
						{overview.billing.lastInvoiceUrl ? (
							<a
								className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-600 underline underline-offset-4"
								href={overview.billing.lastInvoiceUrl}
								rel="noreferrer"
								target="_blank"
							>
								<FileTextIcon className="size-3" /> View invoice
							</a>
						) : null}
					</div>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Secure Stripe actions
					</CardTitle>
					<CardDescription>
						Stripe-hosted Checkout and Customer Portal handle payment methods,
						tax IDs, subscription changes, and invoice downloads. Switchbord
						never stores card or bank details.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="flex flex-col gap-3 sm:flex-row">
						<Button
							disabled={stripeActionLoading}
							onClick={() =>
								void redirectToStripe(
									"/api/settings/billing/checkout",
									setStripeStatus,
								)
							}
							type="button"
						>
							<ExternalLinkIcon className="size-4" /> Start or update
							subscription
						</Button>
						<Button
							disabled={stripeActionLoading}
							onClick={() =>
								void redirectToStripe(
									"/api/settings/billing/portal",
									setStripeStatus,
								)
							}
							type="button"
							variant="outline"
						>
							<ShieldCheckIcon className="size-4" /> Open billing portal
						</Button>
					</div>
					<SaveStatus status={stripeStatus} />
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Corporate billing profile
					</CardTitle>
					<CardDescription>
						Add business identity and procurement details when the organization
						is ready. These fields sync to Stripe customer metadata/address
						where appropriate.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form className="flex flex-col gap-6" onSubmit={handleBillingSubmit}>
						<FieldGroup>
							<div className="grid gap-4 md:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="business-name">Business name</FieldLabel>
									<Input
										id="business-name"
										onChange={(event) =>
											updateField(
												setBillingForm,
												"businessName",
												event.target.value,
											)
										}
										value={billingForm.businessName}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="billing-email">Billing email</FieldLabel>
									<Input
										id="billing-email"
										onChange={(event) =>
											updateField(
												setBillingForm,
												"billingEmail",
												event.target.value,
											)
										}
										type="email"
										value={billingForm.billingEmail}
									/>
								</Field>
								<Field>
									<FieldLabel>Billing interval</FieldLabel>
									<Select
										onValueChange={(value) =>
											updateField(
												setBillingForm,
												"billingInterval",
												value as BillingSettings["billingInterval"],
											)
										}
										value={billingForm.billingInterval}
									>
										<SelectTrigger className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												<SelectItem value="monthly">Monthly</SelectItem>
												<SelectItem value="annual">Annual</SelectItem>
											</SelectGroup>
										</SelectContent>
									</Select>
								</Field>
								<Field>
									<FieldLabel htmlFor="plan-name">Plan name</FieldLabel>
									<Input
										id="plan-name"
										onChange={(event) =>
											updateField(
												setBillingForm,
												"planName",
												event.target.value,
											)
										}
										value={billingForm.planName}
									/>
								</Field>
							</div>

							<div className="grid gap-4 md:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="tax-id">Tax/VAT ID</FieldLabel>
									<Input
										id="tax-id"
										onChange={(event) =>
											updateField(setBillingForm, "taxId", event.target.value)
										}
										value={billingForm.taxId}
									/>
									<FieldDescription>
										Use Stripe Portal for validated tax IDs; this field is an
										internal procurement reference.
									</FieldDescription>
								</Field>
								<Field>
									<FieldLabel htmlFor="tax-code">
										Tax code / fiscal code
									</FieldLabel>
									<Input
										id="tax-code"
										onChange={(event) =>
											updateField(setBillingForm, "taxCode", event.target.value)
										}
										value={billingForm.taxCode}
									/>
								</Field>
							</div>

							<div className="grid gap-4 md:grid-cols-2">
								{(
									[
										["addressLine1", "Address line 1"],
										["addressLine2", "Address line 2"],
										["city", "City"],
										["region", "State / region"],
										["postalCode", "Postal code"],
										["country", "Country code"],
									] as const
								).map(([key, label]) => (
									<Field key={key}>
										<FieldLabel htmlFor={key}>{label}</FieldLabel>
										<Input
											id={key}
											maxLength={key === "country" ? 2 : undefined}
											onChange={(event) =>
												updateField(
													setBillingForm,
													key,
													key === "country"
														? event.target.value.toUpperCase()
														: event.target.value,
												)
											}
											placeholder={key === "country" ? "US" : undefined}
											value={billingForm[key]}
										/>
									</Field>
								))}
							</div>

							<div className="grid gap-4 md:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="invoice-reference">
										Invoice reference
									</FieldLabel>
									<Input
										id="invoice-reference"
										onChange={(event) =>
											updateField(
												setBillingForm,
												"invoiceReference",
												event.target.value,
											)
										}
										value={billingForm.invoiceReference}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="purchase-order-number">
										Purchase order
									</FieldLabel>
									<Input
										id="purchase-order-number"
										onChange={(event) =>
											updateField(
												setBillingForm,
												"purchaseOrderNumber",
												event.target.value,
											)
										}
										value={billingForm.purchaseOrderNumber}
									/>
								</Field>
							</div>
						</FieldGroup>
						<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
							<SaveStatus status={saveStatus} />
							<Button type="submit">Save billing profile</Button>
						</div>
					</form>
				</CardContent>
			</Card>
		</div>
	);
};
