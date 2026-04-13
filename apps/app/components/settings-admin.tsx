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
import { cn } from "@repo/design-system/lib/utils";
import type {
	BillingSettings,
	CustomerDataSettings,
	IntegrationInstall,
	SettingsOverview,
	WorkspaceMemberRole,
} from "@repo/domain";
import {
	CheckCircle2Icon,
	CopyIcon,
	KeyRoundIcon,
	PlugZapIcon,
	RouteIcon,
	ShieldEllipsisIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useMemo, useState, useTransition } from "react";
import { AccessManagementPanel } from "./access-management-panel";
import { ApiKeyManagementPanel } from "./api-key-management-panel";
import { ProviderSecretsPanel } from "./provider-secrets-panel";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

type SaveKey =
	| "billing"
	| "channel"
	| "customerData"
	| "integrations"
	| "workspace";

const initialSaveState: SaveState = { kind: "idle" };

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const integrationStatusVariant = (status: IntegrationInstall["status"]) => {
	switch (status) {
		case "configured":
			return "secondary";
		case "attention":
			return "destructive";
		default:
			return "outline";
	}
};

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

const friendlySaveError = (errorCode: string) => {
	switch (errorCode) {
		case "workspace_slug_taken":
			return "This workspace slug is already in use. Choose a different slug.";
		case "slug_invalid":
			return "Slug must use lowercase letters, numbers, and hyphens only.";
		default:
			return errorCode;
	}
};

export const SettingsAdmin = ({
	currentRole,
	initialOverview,
	runtimeProviderApiVersion,
}: {
	currentRole: WorkspaceMemberRole | null;
	initialOverview: SettingsOverview;
	runtimeProviderApiVersion: string;
}) => {
	const canManageAccess = currentRole === "owner" || currentRole === "admin";
	const router = useRouter();
	const [overview, setOverview] = useState(initialOverview);
	const [workspaceForm, setWorkspaceForm] = useState({
		name: initialOverview.workspace.name,
		slug: initialOverview.workspace.slug,
		locale: initialOverview.workspace.locale,
		timezone: initialOverview.workspace.timezone,
	});
	const [channelForm, setChannelForm] = useState({
		displayName: initialOverview.channel.displayName,
		isActive: initialOverview.channel.isActive,
		phoneNumberId: initialOverview.channel.phoneNumberId,
		wabaId: initialOverview.channel.wabaId,
		phoneNumberE164: initialOverview.channel.phoneNumberE164,
	});
	const [customerDataForm, setCustomerDataForm] = useState(
		initialOverview.customerData,
	);
	const [billingForm, setBillingForm] = useState(initialOverview.billing);
	const [integrationsForm, setIntegrationsForm] = useState(
		initialOverview.developer.integrations,
	);
	const [copiedEndpointId, setCopiedEndpointId] = useState<string | null>(null);
	const [statuses, setStatuses] = useState<Record<SaveKey, SaveState>>({
		billing: initialSaveState,
		channel: initialSaveState,
		customerData: initialSaveState,
		integrations: initialSaveState,
		workspace: initialSaveState,
	});
	const [, startTransition] = useTransition();

	const applyOverview = (nextOverview: SettingsOverview) => {
		setOverview(nextOverview);
		setWorkspaceForm({
			name: nextOverview.workspace.name,
			slug: nextOverview.workspace.slug,
			locale: nextOverview.workspace.locale,
			timezone: nextOverview.workspace.timezone,
		});
		setChannelForm({
			displayName: nextOverview.channel.displayName,
			isActive: nextOverview.channel.isActive,
			phoneNumberId: nextOverview.channel.phoneNumberId,
			wabaId: nextOverview.channel.wabaId,
			phoneNumberE164: nextOverview.channel.phoneNumberE164,
		});
		setCustomerDataForm(nextOverview.customerData);
		setBillingForm(nextOverview.billing);
		setIntegrationsForm(nextOverview.developer.integrations);
	};

	const saveSection = (
		key: SaveKey,
		path: string,
		payload:
			| BillingSettings
			| CustomerDataSettings
			| {
					readonly integrations: readonly IntegrationInstall[];
			  }
			| {
					readonly displayName: string;
					readonly isActive: boolean;
					readonly phoneNumberId: string;
					readonly wabaId: string;
					readonly phoneNumberE164?: string;
			  }
			| {
					readonly name: string;
					readonly slug: string;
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
					if (key === "workspace") {
						router.refresh();
					}
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "Something went wrong.";
					setStatuses((current) => ({
						...current,
						[key]: {
							kind: "error",
							message: friendlySaveError(errorCode),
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
			"Workspace profile updated. Refreshing navigation…",
		);
	};

	const handleIntegrationsSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		saveSection(
			"integrations",
			"/api/settings/integrations",
			{ integrations: integrationsForm },
			"Integration inventory updated.",
		);
	};

	const copyToClipboard = async (id: string, value: string) => {
		await navigator.clipboard.writeText(value);
		setCopiedEndpointId(id);
		window.setTimeout(() => setCopiedEndpointId(null), 1500);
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

	const timezoneOptions = useMemo(() => {
		try {
			return Intl.supportedValuesOf("timeZone");
		} catch {
			return ["UTC"];
		}
	}, []);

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
						<div>Phone Number ID: {overview.channel.phoneNumberId}</div>
						<div>WABA ID: {overview.channel.wabaId}</div>
						<div>Provider API: {runtimeProviderApiVersion}</div>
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
				<TabsList
					className={cn(
						"grid w-full grid-cols-2",
						canManageAccess ? "lg:grid-cols-10" : "lg:grid-cols-9",
					)}
				>
					<TabsTrigger value="general">General</TabsTrigger>
					<TabsTrigger value="customer-data">Customer data</TabsTrigger>
					<TabsTrigger value="billing">Billing</TabsTrigger>
					<TabsTrigger value="provider">Provider</TabsTrigger>
					<TabsTrigger value="developer">Developer</TabsTrigger>
					<TabsTrigger value="api-keys">API keys</TabsTrigger>
					<TabsTrigger value="operations">Operations</TabsTrigger>
					{canManageAccess ? (
						<TabsTrigger value="access">Access</TabsTrigger>
					) : null}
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
											<FieldLabel htmlFor="workspace-slug">Slug</FieldLabel>
											<Input
												id="workspace-slug"
												onChange={(event) =>
													setWorkspaceForm((current) => ({
														...current,
														slug: event.target.value,
													}))
												}
												placeholder="workspace-slug"
												value={workspaceForm.slug}
											/>
											<FieldDescription>
												Used by URLs and workspace identity.
											</FieldDescription>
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
												placeholder="en"
												value={workspaceForm.locale}
											/>
											<FieldDescription>
												Use BCP-47 locale (for example en, en-GB, it-IT).
											</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor="workspace-timezone">
												Timezone
											</FieldLabel>
											<Input
												id="workspace-timezone"
												list="workspace-timezone-options"
												onChange={(event) =>
													setWorkspaceForm((current) => ({
														...current,
														timezone: event.target.value,
													}))
												}
												placeholder="Europe/Rome"
												value={workspaceForm.timezone}
											/>
											<datalist id="workspace-timezone-options">
												{timezoneOptions.map((timezone) => (
													<option key={timezone} value={timezone} />
												))}
											</datalist>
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
											<FieldLabel htmlFor="channel-phone-number-id">
												Phone Number ID
											</FieldLabel>
											<Input
												id="channel-phone-number-id"
												onChange={(event) =>
													setChannelForm((current) => ({
														...current,
														phoneNumberId: event.target.value,
													}))
												}
												placeholder="1035860172949802"
												value={channelForm.phoneNumberId}
											/>
											<FieldDescription>
												Exact Meta Phone Number ID used for send + validation.
											</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor="channel-waba-id">WABA ID</FieldLabel>
											<Input
												id="channel-waba-id"
												onChange={(event) =>
													setChannelForm((current) => ({
														...current,
														wabaId: event.target.value,
													}))
												}
												placeholder="123456789012345"
												value={channelForm.wabaId}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="channel-phone">
												Display phone
											</FieldLabel>
											<Input
												id="channel-phone"
												onChange={(event) =>
													setChannelForm((current) => ({
														...current,
														phoneNumberE164: event.target.value,
													}))
												}
												placeholder="+393289214993"
												value={channelForm.phoneNumberE164}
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
										<Button type="submit">Save channel mapping</Button>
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

				<TabsContent value="provider">
					<div className="grid gap-4">
						<Card className="border-border/70">
							<CardHeader>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-1">
										<CardTitle>WhatsApp provider readiness</CardTitle>
										<CardDescription>
											Connection progress for the workspace-managed provider
											credentials and webhook verification path.
										</CardDescription>
									</div>
									<Badge
										variant={
											overview.onboarding.complete ? "secondary" : "outline"
										}
									>
										{overview.onboarding.completedCount}/
										{overview.onboarding.totalCount} complete
									</Badge>
								</div>
							</CardHeader>
							<CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
								{overview.onboarding.checklist.map((item) => (
									<div
										className="rounded-xl border border-border/70 p-4"
										key={item.id}
									>
										<div className="flex items-center justify-between gap-3">
											<div className="font-medium">{item.label}</div>
											<Badge variant={item.complete ? "secondary" : "outline"}>
												{item.complete ? "done" : "pending"}
											</Badge>
										</div>
										<p className="mt-2 text-sm text-muted-foreground">
											{item.description}
										</p>
									</div>
								))}
							</CardContent>
						</Card>

						<ProviderSecretsPanel
							onOverviewChange={applyOverview}
							overview={overview}
						/>
					</div>
				</TabsContent>

				<TabsContent value="developer">
					<div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
						<div className="flex flex-col gap-4">
							<Card className="border-border/70">
								<CardHeader>
									<CardTitle>Endpoint catalog</CardTitle>
									<CardDescription>
										These are the live app, API, webhook, and docs entrypoints
										currently exposed from runtime configuration.
									</CardDescription>
								</CardHeader>
								<CardContent className="flex flex-col gap-3">
									{overview.developer.endpoints.map((endpoint) => (
										<div
											className="rounded-xl border border-border/70 p-4"
											key={endpoint.id}
										>
											<div className="flex items-start justify-between gap-3">
												<div className="flex flex-col gap-1">
													<div className="flex items-center gap-2">
														<RouteIcon className="size-4 text-muted-foreground" />
														<span className="font-medium">
															{endpoint.label}
														</span>
														<Badge variant="outline">{endpoint.kind}</Badge>
													</div>
													<p className="text-sm text-muted-foreground">
														{endpoint.purpose}
													</p>
												</div>
												<Button
													onClick={() =>
														void copyToClipboard(endpoint.id, endpoint.url)
													}
													size="sm"
													variant="outline"
												>
													<CopyIcon data-icon="inline-start" />
													{copiedEndpointId === endpoint.id ? "Copied" : "Copy"}
												</Button>
											</div>
											<div className="mt-3 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs text-muted-foreground">
												{endpoint.url}
											</div>
										</div>
									))}
								</CardContent>
							</Card>

							<Card className="border-border/70">
								<CardHeader>
									<CardTitle>Credential inventory</CardTitle>
									<CardDescription>
										Provider secrets (Meta access token, Meta App Secret, verify
										token) are workspace-managed through the Provider tab.
										Platform bootstrap credentials use environment variables.
									</CardDescription>
								</CardHeader>
								<CardContent className="grid gap-3 md:grid-cols-2">
									{overview.developer.credentials.map((credential) => (
										<div
											className="rounded-xl border border-border/70 p-4"
											key={credential.id}
										>
											<div className="flex items-center justify-between gap-3">
												<div className="font-medium">{credential.label}</div>
												<div className="flex flex-wrap gap-2">
													<Badge
														variant={
															credential.configured
																? "secondary"
																: "destructive"
														}
													>
														{credential.configured ? "configured" : "missing"}
													</Badge>
													<Badge variant="outline">{credential.source}</Badge>
												</div>
											</div>
											<p className="mt-2 text-sm text-muted-foreground">
												{credential.description}
											</p>
										</div>
									))}
								</CardContent>
							</Card>
						</div>

						<Card className="border-border/70">
							<CardHeader>
								<CardTitle>Integration inventory</CardTitle>
								<CardDescription>
									Track connector readiness for provider, CRM, marketing, and
									support surfaces. This persists at the workspace level.
								</CardDescription>
							</CardHeader>
							<CardContent>
								<form
									className="flex flex-col gap-5"
									onSubmit={handleIntegrationsSubmit}
								>
									<div className="flex flex-col gap-4">
										{integrationsForm.map((integration, index) => (
											<div
												className="rounded-xl border border-border/70 p-4"
												key={integration.id}
											>
												<div className="flex items-start justify-between gap-3">
													<div className="flex flex-col gap-1">
														<div className="flex items-center gap-2">
															<PlugZapIcon className="size-4 text-muted-foreground" />
															<span className="font-medium">
																{integration.name}
															</span>
															<Badge variant="outline">
																{integration.category}
															</Badge>
														</div>
														<p className="text-sm text-muted-foreground">
															{integration.notes || "No connector notes yet."}
														</p>
													</div>
													<Badge
														variant={integrationStatusVariant(
															integration.status,
														)}
													>
														{integration.status}
													</Badge>
												</div>

												<div className="mt-4 flex flex-col gap-4">
													<FieldGroup>
														<Field>
															<FieldLabel
																htmlFor={`integration-endpoint-${integration.id}`}
															>
																Endpoint URL
															</FieldLabel>
															<Input
																id={`integration-endpoint-${integration.id}`}
																onChange={(event) =>
																	setIntegrationsForm((current) =>
																		current.map((candidate, candidateIndex) =>
																			candidateIndex === index
																				? {
																						...candidate,
																						endpointUrl: event.target.value,
																					}
																				: candidate,
																		),
																	)
																}
																placeholder="https://service.example.com"
																value={integration.endpointUrl}
															/>
														</Field>
														<Field>
															<FieldLabel>Readiness</FieldLabel>
															<Select
																onValueChange={(value) =>
																	setIntegrationsForm((current) =>
																		current.map((candidate, candidateIndex) =>
																			candidateIndex === index
																				? {
																						...candidate,
																						status:
																							value as IntegrationInstall["status"],
																					}
																				: candidate,
																		),
																	)
																}
																value={integration.status}
															>
																<SelectTrigger className="w-full">
																	<SelectValue />
																</SelectTrigger>
																<SelectContent>
																	<SelectGroup>
																		<SelectItem value="configured">
																			Configured
																		</SelectItem>
																		<SelectItem value="attention">
																			Attention
																		</SelectItem>
																		<SelectItem value="planned">
																			Planned
																		</SelectItem>
																	</SelectGroup>
																</SelectContent>
															</Select>
														</Field>
														<Field>
															<FieldLabel
																htmlFor={`integration-notes-${integration.id}`}
															>
																Notes
															</FieldLabel>
															<Input
																id={`integration-notes-${integration.id}`}
																onChange={(event) =>
																	setIntegrationsForm((current) =>
																		current.map((candidate, candidateIndex) =>
																			candidateIndex === index
																				? {
																						...candidate,
																						notes: event.target.value,
																					}
																				: candidate,
																		),
																	)
																}
																placeholder="Runtime notes or ownership details"
																value={integration.notes}
															/>
														</Field>
														<Field orientation="horizontal">
															<Switch
																checked={integration.enabled}
																onCheckedChange={(checked) =>
																	setIntegrationsForm((current) =>
																		current.map((candidate, candidateIndex) =>
																			candidateIndex === index
																				? {
																						...candidate,
																						enabled: checked,
																					}
																				: candidate,
																		),
																	)
																}
															/>
															<FieldContent>
																<FieldTitle>Enabled</FieldTitle>
																<FieldDescription>
																	Disable connectors that should stay visible
																	but out of runtime use.
																</FieldDescription>
															</FieldContent>
														</Field>
													</FieldGroup>
												</div>
											</div>
										))}
									</div>
									<div className="flex items-center justify-between gap-3">
										<div className="flex items-center gap-2 text-sm text-muted-foreground">
											{overview.developer.credentials.every(
												({ configured }) => configured,
											) ? (
												<CheckCircle2Icon className="size-4" />
											) : (
												<TriangleAlertIcon className="size-4" />
											)}
											<KeyRoundIcon className="size-4" />
											Runtime credential coverage is reported separately from
											connector inventory.
										</div>
										<div className="flex items-center gap-3">
											<SaveStatus status={statuses.integrations} />
											<Button type="submit">Save integrations</Button>
										</div>
									</div>
								</form>
							</CardContent>
						</Card>
					</div>
				</TabsContent>

				<TabsContent value="api-keys">
					<ApiKeyManagementPanel />
				</TabsContent>

				<TabsContent value="operations">
					<Card className="border-border/70">
						<CardHeader>
							<CardTitle>Runtime event stream</CardTitle>
							<CardDescription>
								Use the dedicated Operations view for near-real-time webhook,
								outbox, and audit activity.
							</CardDescription>
						</CardHeader>
						<CardContent className="flex items-center justify-between gap-3">
							<p className="text-sm text-muted-foreground">
								This surface shows ingress, processing, and dispatch attempts.
							</p>
							<Button asChild>
								<a href="/operations" rel="noreferrer">
									<ShieldEllipsisIcon data-icon="inline-start" />
									Open Operations
								</a>
							</Button>
						</CardContent>
					</Card>
				</TabsContent>

				{canManageAccess ? (
					<TabsContent value="access">
						<AccessManagementPanel
							onOverviewChange={applyOverview}
							overview={overview}
						/>
					</TabsContent>
				) : null}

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
