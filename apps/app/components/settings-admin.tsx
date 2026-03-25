"use client";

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
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldTitle,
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
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type {
	BillingSettings,
	CustomerDataSettings,
	SettingsOverview,
} from "@repo/domain";
import { providerConstraints } from "@repo/whatsapp";
import { type FormEvent, useState, useTransition } from "react";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

type SaveKey = "billing" | "channel" | "customerData" | "workspace";

const initialSaveState: SaveState = { kind: "idle" };

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SurfaceCard = ({
	audience,
	description,
	items,
	title,
	tone = "outline",
}: {
	audience: string;
	description: string;
	items: readonly string[];
	title: string;
	tone?: "outline" | "secondary";
}) => (
	<Card className="border-border/70">
		<CardHeader className="gap-3">
			<div className="flex items-center justify-between gap-3">
				<CardTitle className="text-base">{title}</CardTitle>
				<Badge variant={tone}>{audience}</Badge>
			</div>
			<CardDescription>{description}</CardDescription>
		</CardHeader>
		<CardContent>
			<ul className="flex flex-col gap-2 text-sm text-muted-foreground">
				{items.map((item) => (
					<li key={item}>{item}</li>
				))}
			</ul>
		</CardContent>
	</Card>
);

const SaveStatus = ({ status }: { status: SaveState }) => {
	if (status.kind === "idle") {
		return null;
	}

	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

export const SettingsAdmin = ({
	initialOverview,
}: {
	initialOverview: SettingsOverview;
}) => {
	const [overview, setOverview] = useState(initialOverview);
	const [workspaceForm, setWorkspaceForm] = useState({
		name: initialOverview.workspace.name,
		locale: initialOverview.workspace.locale,
		timezone: initialOverview.workspace.timezone,
	});
	const [channelForm, setChannelForm] = useState({
		displayName: initialOverview.channel.displayName,
		isActive: initialOverview.channel.isActive,
	});
	const [customerDataForm, setCustomerDataForm] = useState(
		initialOverview.customerData,
	);
	const [billingForm, setBillingForm] = useState(initialOverview.billing);
	const [statuses, setStatuses] = useState<Record<SaveKey, SaveState>>({
		billing: initialSaveState,
		channel: initialSaveState,
		customerData: initialSaveState,
		workspace: initialSaveState,
	});
	const [, startTransition] = useTransition();

	const applyOverview = (nextOverview: SettingsOverview) => {
		setOverview(nextOverview);
		setWorkspaceForm({
			name: nextOverview.workspace.name,
			locale: nextOverview.workspace.locale,
			timezone: nextOverview.workspace.timezone,
		});
		setChannelForm({
			displayName: nextOverview.channel.displayName,
			isActive: nextOverview.channel.isActive,
		});
		setCustomerDataForm(nextOverview.customerData);
		setBillingForm(nextOverview.billing);
	};

	const saveSection = (
		key: SaveKey,
		path: string,
		payload:
			| BillingSettings
			| CustomerDataSettings
			| {
					readonly displayName: string;
					readonly isActive: boolean;
			  }
			| {
					readonly name: string;
					readonly locale: string;
					readonly timezone: string;
			  },
		successMessage: string,
	) => {
		setStatuses((current) => ({
			...current,
			[key]: { kind: "saving", message: "Saving…" },
		}));

		startTransition(() => {
			void fetch(path, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(payload),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}

					applyOverview(body.overview);
					setStatuses((current) => ({
						...current,
						[key]: { kind: "saved", message: successMessage },
					}));
				})
				.catch((error) => {
					setStatuses((current) => ({
						...current,
						[key]: {
							kind: "error",
							message:
								error instanceof Error
									? error.message
									: "Something went wrong.",
						},
					}));
				});
		});
	};

	const handleWorkspaceSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		saveSection(
			"workspace",
			"/api/settings/workspace",
			workspaceForm,
			"Workspace profile updated.",
		);
	};

	const handleChannelSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		saveSection(
			"channel",
			"/api/settings/channel",
			channelForm,
			"Channel settings updated.",
		);
	};

	const handleCustomerDataSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		saveSection(
			"customerData",
			"/api/settings/customer-data",
			customerDataForm,
			"Customer-data policy updated.",
		);
	};

	const handleBillingSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		saveSection(
			"billing",
			"/api/settings/billing",
			billingForm,
			"Billing settings updated.",
		);
	};

	return (
		<>
			<div className="grid gap-4 lg:grid-cols-3">
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Workspace</CardDescription>
						<CardTitle>{overview.workspace.name}</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Slug: {overview.workspace.slug}</div>
						<div>Locale: {overview.workspace.locale}</div>
						<div>Timezone: {overview.workspace.timezone}</div>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Channel</CardDescription>
						<CardTitle>{overview.channel.displayName}</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Phone: {overview.channel.phoneNumberE164}</div>
						<div>Provider API: {providerConstraints.apiVersion}</div>
						<div>
							Status: {overview.channel.isActive ? "active" : "inactive"}
						</div>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Customer data</CardDescription>
						<CardTitle>
							{overview.customerData.retentionWindowDays} days
						</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Export cadence: {overview.customerData.exportCadence}</div>
						<div>PII access: {overview.customerData.piiAccess}</div>
						<div>
							CSV exports:{" "}
							{overview.customerData.allowCsvExports ? "enabled" : "disabled"}
						</div>
					</CardContent>
				</Card>
			</div>

			<Tabs className="gap-4" defaultValue="general">
				<TabsList className="grid w-full grid-cols-2 lg:grid-cols-5">
					<TabsTrigger value="general">General</TabsTrigger>
					<TabsTrigger value="customer-data">Customer data</TabsTrigger>
					<TabsTrigger value="billing">Billing</TabsTrigger>
					<TabsTrigger value="developer">Developer</TabsTrigger>
					<TabsTrigger value="rollout">Rollout</TabsTrigger>
				</TabsList>

				<TabsContent value="general">
					<div className="grid gap-4 lg:grid-cols-2">
						<Card className="border-border/70">
							<CardHeader>
								<CardTitle>Workspace profile</CardTitle>
								<CardDescription>
									Update the operator-facing identity for this workspace.
								</CardDescription>
							</CardHeader>
							<CardContent>
								<form
									className="flex flex-col gap-5"
									onSubmit={handleWorkspaceSubmit}
								>
									<FieldGroup>
										<Field>
											<FieldLabel htmlFor="workspace-name">Name</FieldLabel>
											<Input
												id="workspace-name"
												onChange={(event) =>
													setWorkspaceForm((current) => ({
														...current,
														name: event.target.value,
													}))
												}
												value={workspaceForm.name}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="workspace-locale">Locale</FieldLabel>
											<Input
												id="workspace-locale"
												onChange={(event) =>
													setWorkspaceForm((current) => ({
														...current,
														locale: event.target.value,
													}))
												}
												value={workspaceForm.locale}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="workspace-timezone">
												Timezone
											</FieldLabel>
											<Input
												id="workspace-timezone"
												onChange={(event) =>
													setWorkspaceForm((current) => ({
														...current,
														timezone: event.target.value,
													}))
												}
												value={workspaceForm.timezone}
											/>
										</Field>
									</FieldGroup>
									<div className="flex items-center justify-between gap-3">
										<SaveStatus status={statuses.workspace} />
										<Button type="submit">Save workspace</Button>
									</div>
								</form>
							</CardContent>
						</Card>

						<Card className="border-border/70">
							<CardHeader>
								<CardTitle>Channel controls</CardTitle>
								<CardDescription>
									Manage the active WhatsApp channel surfaced in the operator
									app.
								</CardDescription>
							</CardHeader>
							<CardContent>
								<form
									className="flex flex-col gap-5"
									onSubmit={handleChannelSubmit}
								>
									<FieldGroup>
										<Field>
											<FieldLabel htmlFor="channel-display-name">
												Display name
											</FieldLabel>
											<Input
												id="channel-display-name"
												onChange={(event) =>
													setChannelForm((current) => ({
														...current,
														displayName: event.target.value,
													}))
												}
												value={channelForm.displayName}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="channel-phone">Phone</FieldLabel>
											<Input
												disabled
												id="channel-phone"
												value={overview.channel.phoneNumberE164}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="channel-provider">
												Provider
											</FieldLabel>
											<Input
												disabled
												id="channel-provider"
												value={overview.channel.provider}
											/>
										</Field>
										<Field orientation="horizontal">
											<Switch
												checked={channelForm.isActive}
												onCheckedChange={(checked) =>
													setChannelForm((current) => ({
														...current,
														isActive: checked,
													}))
												}
											/>
											<FieldContent>
												<FieldTitle>Channel active</FieldTitle>
												<FieldDescription>
													Inactive channels stay visible but should not be used
													for dispatch.
												</FieldDescription>
											</FieldContent>
										</Field>
									</FieldGroup>
									<div className="flex items-center justify-between gap-3">
										<div className="flex flex-wrap items-center gap-2">
											{overview.channel.qualityRating ? (
												<Badge variant="secondary">
													Quality {overview.channel.qualityRating}
												</Badge>
											) : null}
											{overview.channel.throughputTier ? (
												<Badge variant="outline">
													Tier {overview.channel.throughputTier}
												</Badge>
											) : null}
										</div>
										<Button type="submit">Save channel</Button>
									</div>
									<SaveStatus status={statuses.channel} />
								</form>
							</CardContent>
						</Card>
					</div>
				</TabsContent>

				<TabsContent value="customer-data">
					<Card className="border-border/70">
						<CardHeader>
							<CardTitle>Customer-data policy</CardTitle>
							<CardDescription>
								Control retention, export cadence, and PII access defaults for
								this workspace.
							</CardDescription>
						</CardHeader>
						<CardContent>
							<form
								className="flex flex-col gap-5"
								onSubmit={handleCustomerDataSubmit}
							>
								<FieldGroup>
									<Field>
										<FieldLabel htmlFor="retention-window-days">
											Retention window (days)
										</FieldLabel>
										<Input
											id="retention-window-days"
											min={30}
											onChange={(event) =>
												setCustomerDataForm((current) => ({
													...current,
													retentionWindowDays: Number(event.target.value),
												}))
											}
											type="number"
											value={customerDataForm.retentionWindowDays}
										/>
									</Field>
									<Field>
										<FieldLabel>Export cadence</FieldLabel>
										<Select
											onValueChange={(value) =>
												setCustomerDataForm((current) => ({
													...current,
													exportCadence:
														value as CustomerDataSettings["exportCadence"],
												}))
											}
											value={customerDataForm.exportCadence}
										>
											<SelectTrigger className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													<SelectItem value="daily">Daily</SelectItem>
													<SelectItem value="weekly">Weekly</SelectItem>
													<SelectItem value="monthly">Monthly</SelectItem>
												</SelectGroup>
											</SelectContent>
										</Select>
									</Field>
									<Field>
										<FieldLabel htmlFor="deletion-request-email">
											Deletion request email
										</FieldLabel>
										<Input
											id="deletion-request-email"
											onChange={(event) =>
												setCustomerDataForm((current) => ({
													...current,
													deletionRequestEmail: event.target.value,
												}))
											}
											type="email"
											value={customerDataForm.deletionRequestEmail}
										/>
									</Field>
									<Field>
										<FieldLabel>PII access</FieldLabel>
										<Select
											onValueChange={(value) =>
												setCustomerDataForm((current) => ({
													...current,
													piiAccess: value as CustomerDataSettings["piiAccess"],
												}))
											}
											value={customerDataForm.piiAccess}
										>
											<SelectTrigger className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													<SelectItem value="standard">Standard</SelectItem>
													<SelectItem value="restricted">Restricted</SelectItem>
												</SelectGroup>
											</SelectContent>
										</Select>
									</Field>
									<Field orientation="horizontal">
										<Switch
											checked={customerDataForm.allowCsvExports}
											onCheckedChange={(checked) =>
												setCustomerDataForm((current) => ({
													...current,
													allowCsvExports: checked,
												}))
											}
										/>
										<FieldContent>
											<FieldTitle>Allow CSV exports</FieldTitle>
											<FieldDescription>
												Disable this if customer exports should stay API-only.
											</FieldDescription>
										</FieldContent>
									</Field>
								</FieldGroup>
								<div className="flex items-center justify-between gap-3">
									<SaveStatus status={statuses.customerData} />
									<Button type="submit">Save customer data policy</Button>
								</div>
							</form>
						</CardContent>
					</Card>
				</TabsContent>

				<TabsContent value="billing">
					<Card className="border-border/70">
						<CardHeader>
							<CardTitle>Billing workspace</CardTitle>
							<CardDescription>
								Store the operational billing identity and invoice metadata the
								team needs for rollout and procurement.
							</CardDescription>
						</CardHeader>
						<CardContent>
							<form
								className="flex flex-col gap-5"
								onSubmit={handleBillingSubmit}
							>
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
										<FieldLabel htmlFor="billing-email">
											Billing email
										</FieldLabel>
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
									<SaveStatus status={statuses.billing} />
									<Button type="submit">Save billing settings</Button>
								</div>
							</form>
						</CardContent>
					</Card>
				</TabsContent>

				<TabsContent value="developer">
					<div className="grid gap-4 lg:grid-cols-2">
						<SurfaceCard
							audience="Control"
							description="State-changing application surface for workspace administration and automation."
							items={[
								"Provision channels, templates, journeys, campaigns, and workspace members.",
								"Own feature flags, webhook endpoints, provider configuration, and future permissions.",
								"Remain the only supported surface for mutating platform configuration.",
							]}
							title="Management API"
						/>
						<SurfaceCard
							audience="Read-oriented"
							description="Developer-facing data access for conversations, deliveries, diagnostics, and reporting."
							items={[
								"Expose conversations, contacts, delivery ledgers, runtime metrics, and audit history.",
								"Prefer stable read contracts and pagination over hidden operator-only joins.",
								"Stay safe to automate without granting config mutation powers.",
							]}
							title="Data API"
							tone="secondary"
						/>
						<SurfaceCard
							audience="Ingress"
							description="Webhook contracts that let external systems push events into the platform."
							items={[
								"Meta status and inbound-message webhooks remain first-class runtime inputs.",
								"Compatibility and partner trigger surfaces stay explicit instead of being hidden inside CRM glue.",
								"Replay, dedupe, and dead-letter behavior should be inspectable from the operator surface.",
							]}
							title="Webhook contracts"
						/>
						<SurfaceCard
							audience="Secrets"
							description="Credential hierarchy should separate browser-safe usage from privileged automation."
							items={[
								"Publishable keys belong to browser and session bootstrap flows only.",
								"Server secrets own provider dispatch, admin tasks, and background workers.",
								"Webhook verification secrets and provider tokens should stay isolated from product UI credentials.",
							]}
							title="Key taxonomy"
							tone="secondary"
						/>
					</div>
				</TabsContent>

				<TabsContent value="rollout">
					<div className="grid gap-4 lg:grid-cols-2">
						<SurfaceCard
							audience="Safety"
							description="Release posture for staged cutover away from Charles."
							items={[
								"Forward-only migration remains the baseline operational stance.",
								"Runtime-safe feature flags should gate destructive or incomplete surfaces across app, API, and worker.",
								"Compatibility stability and replayability stay ahead of broad campaign or journey expansion.",
							]}
							title="Release discipline"
						/>
						<SurfaceCard
							audience="Delivery"
							description="What matters most before public contributor and partner expansion."
							items={[
								"Durable runtime ownership, auth hardening, and provider truth outrank aesthetic polish.",
								"Developer-facing information architecture should reduce ambiguity about keys, APIs, and webhook roles.",
								"Documentation and product UI should tell the same story about how the platform is operated.",
							]}
							title="Current priority posture"
							tone="secondary"
						/>
					</div>
				</TabsContent>
			</Tabs>
		</>
	);
};
