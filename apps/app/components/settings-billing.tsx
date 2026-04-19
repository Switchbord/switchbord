"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Field,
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
import { type FormEvent, useState, useTransition } from "react";
import { useSettingsOverview } from "./settings-context";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SaveStatus = ({ status }: { status: SaveState }) => {
	if (status.kind === "idle") {
		return null;
	}
	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

export const SettingsBillingSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const [billingForm, setBillingForm] = useState(overview.billing);
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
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
					const errorCode =
						error instanceof Error ? error.message : "Something went wrong.";
					setSaveStatus({
						kind: "error",
						message: errorCode,
					});
				});
		});
	};

	return (
		<section className="flex flex-col py-8 first:pt-4 border-b border-border/70 last:border-0 w-full mb-6">
			<div className="mb-6 space-y-1">
				<h2 className="text-xl font-semibold tracking-tight">
					Billing workspace
				</h2>
				<p className="text-sm text-muted-foreground">
					Store the operational billing identity and invoice metadata the team
					needs for rollout and procurement.
				</p>
			</div>
			<div className="space-y-6 flex flex-col">
				<form className="flex flex-col gap-5" onSubmit={handleBillingSubmit}>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="plan-name">Plan name</FieldLabel>
							<Input
								id="plan-name"
								onChange={(event) =>
									setBillingForm((current) => ({
										...current,
										planName: event.target.value,
									}))
								}
								value={billingForm.planName}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="billing-email">Billing email</FieldLabel>
							<Input
								id="billing-email"
								onChange={(event) =>
									setBillingForm((current) => ({
										...current,
										billingEmail: event.target.value,
									}))
								}
								type="email"
								value={billingForm.billingEmail}
							/>
						</Field>
						<Field>
							<FieldLabel>Billing interval</FieldLabel>
							<Select
								onValueChange={(value) =>
									setBillingForm((current) => ({
										...current,
										billingInterval:
											value as BillingSettings["billingInterval"],
									}))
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
							<FieldLabel htmlFor="invoice-reference">
								Invoice reference
							</FieldLabel>
							<Input
								id="invoice-reference"
								onChange={(event) =>
									setBillingForm((current) => ({
										...current,
										invoiceReference: event.target.value,
									}))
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
									setBillingForm((current) => ({
										...current,
										purchaseOrderNumber: event.target.value,
									}))
								}
								value={billingForm.purchaseOrderNumber}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="tax-id">Tax ID</FieldLabel>
							<Input
								id="tax-id"
								onChange={(event) =>
									setBillingForm((current) => ({
										...current,
										taxId: event.target.value,
									}))
								}
								value={billingForm.taxId}
							/>
						</Field>
					</FieldGroup>
					<div className="flex items-center justify-between gap-3">
						<SaveStatus status={saveStatus} />
						<Button type="submit">Save billing settings</Button>
					</div>
				</form>
			</div>
		</section>
	);
};
