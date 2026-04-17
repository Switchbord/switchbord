"use client";

import type { UsageStats } from "@repo/database";
import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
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
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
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
	HelpCircleIcon,
	KeyRoundIcon,
	PlugZapIcon,
	RouteIcon,
	ShieldEllipsisIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useMemo, useState, useTransition } from "react";
import { AccessManagementPanel } from "./access-management-panel";
import { ApiKeyManagementPanel } from "./api-key-management-panel";
import { LlmProvidersPanel } from "./llm-providers-panel";
import { ProviderSecretsPanel } from "./provider-secrets-panel";
import { UsagePanel } from "./usage-panel";
import { WorkspaceLogoUpload } from "./workspace-logo-upload";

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
	usageStats,
}: {
	currentRole: WorkspaceMemberRole | null;
	initialOverview: SettingsOverview;
	runtimeProviderApiVersion: string;
	usageStats: UsageStats;
}) => {
	const canManageAccess = currentRole === "owner" || currentRole === "admin";
	const router = useRouter();
	const searchParams = useSearchParams();
	const activeTab = searchParams.get("tab") ?? "general";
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

	const applyGDPRBaseline = () => {
		setCustomerDataForm((current) => ({
			...current,
			retentionWindowDays: 90,
			exportCadence: "monthly",
			piiAccess: "restricted",
			allowCsvExports: false,
		}));
	};

	const defaultPolicy: CustomerDataSettings = {
		retentionWindowDays: 365,
		exportCadence: "weekly",
		deletionRequestEmail: `privacy@${initialOverview.workspace.slug}.local`,
		piiAccess: "standard",
		allowCsvExports: true,
	};

	const isDefaultSetting = (key: keyof CustomerDataSettings) =>
		customerDataForm[key] === defaultPolicy[key];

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
				<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
					<div className="mb-6 space-y-1">
						<p className="text-sm text-muted-foreground">Workspace</p>
						<h2 className="text-xl font-semibold tracking-tight">
							{overview.workspace.name}
						</h2>
					</div>
					<div className="space-y-6 flex flex-col space-y-2 text-sm text-muted-foreground">
						<div>Slug: {overview.workspace.slug}</div>
						<div>Locale: {overview.workspace.locale}</div>
						<div>Timezone: {overview.workspace.timezone}</div>
					</div>
				</section>
				<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
					<div className="mb-6 space-y-1">
						<p className="text-sm text-muted-foreground">Channel</p>
						<h2 className="text-xl font-semibold tracking-tight">
							{overview.channel.displayName}
						</h2>
					</div>
					<div className="space-y-6 flex flex-col space-y-2 text-sm text-muted-foreground">
						<div>Phone: {overview.channel.phoneNumberE164}</div>
						<div>WhatsApp phone ID: {overview.channel.phoneNumberId}</div>
						<div>WhatsApp Business Account ID: {overview.channel.wabaId}</div>
						<div>Provider API: {runtimeProviderApiVersion}</div>
						<div>
							Status: {overview.channel.isActive ? "active" : "inactive"}
						</div>
					</div>
				</section>
				<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
					<div className="mb-6 space-y-1">
						<p className="text-sm text-muted-foreground">Customer data</p>
						<h2 className="text-xl font-semibold tracking-tight">
							{overview.customerData.retentionWindowDays} days
						</h2>
					</div>
					<div className="space-y-6 flex flex-col space-y-2 text-sm text-muted-foreground">
						<div>Export cadence: {overview.customerData.exportCadence}</div>
						<div>PII access: {overview.customerData.piiAccess}</div>
						<div>
							CSV exports:{" "}
							{overview.customerData.allowCsvExports ? "enabled" : "disabled"}
						</div>
					</div>
				</section>
			</div>

			<Tabs
				className="gap-4"
				value={activeTab}
				onValueChange={(tab) => {
					const params = new URLSearchParams(searchParams.toString());
					if (tab === "general") {
						params.delete("tab");
					} else {
						params.set("tab", tab);
					}
					const qs = params.toString();
					router.replace(qs ? `/settings?${qs}` : "/settings", {
						scroll: false,
					});
				}}
			>
				<TabsList
					className={cn(
						"grid w-full grid-cols-2",
						"hidden md:grid",
						canManageAccess ? "lg:grid-cols-12" : "lg:grid-cols-11",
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
					<TabsTrigger value="usage">Usage</TabsTrigger>
					<TabsTrigger value="ai-providers">AI Providers</TabsTrigger>
				</TabsList>

				<TabsContent value="general">
					<div className="grid gap-4 lg:grid-cols-2">
						<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="mb-6 space-y-1">
								<h2 className="text-xl font-semibold tracking-tight">
									Workspace profile
								</h2>
								<p className="text-sm text-muted-foreground">
									Update the operator-facing identity for this workspace.
								</p>
							</div>
							<div className="space-y-6 flex flex-col">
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

								{/* Workspace logo */}
								<div className="pt-4 border-t border-border/60">
									<div className="mb-3 space-y-1">
										<p className="text-sm font-medium">Workspace logo</p>
										<p className="text-xs text-muted-foreground">
											Shown in the operator app and exported assets.
										</p>
									</div>
									<WorkspaceLogoUpload
										workspaceName={overview.workspace.name}
										size="md"
									/>
								</div>
							</div>
						</section>

						<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="mb-6 space-y-1">
								<h2 className="text-xl font-semibold tracking-tight">
									Channel controls
								</h2>
								<p className="text-sm text-muted-foreground">
									Manage the active WhatsApp channel surfaced in the operator
									app.
								</p>
							</div>
							<div className="space-y-6 flex flex-col">
								<form
									className="flex flex-col gap-5"
									onSubmit={handleChannelSubmit}
								>
									<div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
										<p className="font-semibold mb-1">
											⚠️ Before saving credentials
										</p>
										<p>
											Your System User must be assigned to this WhatsApp
											Business Account in Meta Business Suite before validation
											will work:
										</p>
										<ol className="mt-2 list-decimal list-inside space-y-1">
											<li>Business Settings → Accounts → WhatsApp Accounts</li>
											<li>
												Select your WABA → Settings → Assigned system users
											</li>
											<li>
												Add your System User with <strong>Full control</strong>
											</li>
										</ol>
										<p className="mt-2">
											Without this step, validation fails with error 190 even
											with a valid token.
										</p>
									</div>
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
												WhatsApp phone ID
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
												The unique ID Meta assigns to this WhatsApp number. Find
												it in Meta Business Manager → Business Settings →
												WhatsApp Accounts → [your account] → Phone Numbers. NOT
												the display number (+1...).
											</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor="channel-waba-id">
												WhatsApp Business Account ID
											</FieldLabel>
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
											<FieldDescription>
												15-digit numeric Account ID from: Meta Business Suite →
												Business Settings → Accounts → WhatsApp Accounts
											</FieldDescription>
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
							</div>
						</section>
					</div>
				</TabsContent>

				<TabsContent value="customer-data">
					<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
						<div className="mb-6 space-y-1 flex justify-between items-start">
							<div>
								<h2 className="text-xl font-semibold tracking-tight">
									Customer-data policy
								</h2>
								<p className="text-sm text-muted-foreground">
									Control retention, export cadence, and PII access defaults for
									this workspace.
								</p>
							</div>
							<Button variant="outline" size="sm" onClick={applyGDPRBaseline}>
								Apply GDPR Baseline
							</Button>
						</div>

						<Alert className="mb-6">
							<TriangleAlertIcon className="h-4 w-4" />
							<AlertTitle>Legal Disclaimer</AlertTitle>
							<AlertDescription>
								These are internal workspace policy mechanisms, not Meta
								WhatsApp provider settings, and do not constitute legal
								compliance. Please refer to the{" "}
								<a
									href="https://docs.switchbord.ai/security/data-protection"
									className="underline underline-offset-4"
								>
									internal docs
								</a>{" "}
								for more details.
							</AlertDescription>
						</Alert>

						<div className="space-y-6 flex flex-col">
							<form
								className="flex flex-col gap-5"
								onSubmit={handleCustomerDataSubmit}
							>
								<FieldGroup>
									<Field>
										<FieldLabel
											htmlFor="retention-window-days"
											className="flex items-center gap-2"
										>
											Retention window (days)
											<TooltipProvider>
												<Tooltip>
													<TooltipTrigger asChild>
														<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
													</TooltipTrigger>
													<TooltipContent>
														<p>
															How long conversational and customer interaction
															records remain accessible.
														</p>
													</TooltipContent>
												</Tooltip>
											</TooltipProvider>
											<Badge variant="outline">
												{isDefaultSetting("retentionWindowDays")
													? "Default"
													: "Workspace Override"}
											</Badge>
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
										<FieldLabel className="flex items-center gap-2">
											Export cadence
											<TooltipProvider>
												<Tooltip>
													<TooltipTrigger asChild>
														<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
													</TooltipTrigger>
													<TooltipContent>
														<p>
															Frequency at which automated bulk exports of
															customer data are compiled.
														</p>
													</TooltipContent>
												</Tooltip>
											</TooltipProvider>
											<Badge variant="outline">
												{isDefaultSetting("exportCadence")
													? "Default"
													: "Workspace Override"}
											</Badge>
										</FieldLabel>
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
										<FieldLabel
											htmlFor="deletion-request-email"
											className="flex items-center gap-2"
										>
											Deletion request email
											<TooltipProvider>
												<Tooltip>
													<TooltipTrigger asChild>
														<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
													</TooltipTrigger>
													<TooltipContent>
														<p>
															Internal email address routed for user deletion or
															data access requests.
														</p>
													</TooltipContent>
												</Tooltip>
											</TooltipProvider>
											<Badge variant="outline">
												{isDefaultSetting("deletionRequestEmail")
													? "Default"
													: "Workspace Override"}
											</Badge>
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
										<FieldLabel className="flex items-center gap-2">
											PII access
											<TooltipProvider>
												<Tooltip>
													<TooltipTrigger asChild>
														<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
													</TooltipTrigger>
													<TooltipContent>
														<p>
															Controls whether standard operators can view
															Personally Identifiable Information.
														</p>
													</TooltipContent>
												</Tooltip>
											</TooltipProvider>
											<Badge variant="outline">
												{isDefaultSetting("piiAccess")
													? "Default"
													: "Workspace Override"}
											</Badge>
										</FieldLabel>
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
											<FieldTitle className="flex items-center gap-2">
												Allow CSV exports
												<TooltipProvider>
													<Tooltip>
														<TooltipTrigger asChild>
															<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
														</TooltipTrigger>
														<TooltipContent>
															<p>
																Allows workspace operators to download bulk
																tabular customer data directly in CSV format.
															</p>
														</TooltipContent>
													</Tooltip>
												</TooltipProvider>
												<Badge variant="outline">
													{isDefaultSetting("allowCsvExports")
														? "Default"
														: "Workspace Override"}
												</Badge>
											</FieldTitle>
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
						</div>
					</section>
				</TabsContent>

				<TabsContent value="billing">
					<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
						<div className="mb-6 space-y-1">
							<h2 className="text-xl font-semibold tracking-tight">
								Billing workspace
							</h2>
							<p className="text-sm text-muted-foreground">
								Store the operational billing identity and invoice metadata the
								team needs for rollout and procurement.
							</p>
						</div>
						<div className="space-y-6 flex flex-col">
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
						</div>
					</section>
				</TabsContent>

				<TabsContent value="provider">
					<div className="grid gap-4">
						<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="mb-6 space-y-1">
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-1">
										<h2 className="text-xl font-semibold tracking-tight">
											WhatsApp provider readiness
										</h2>
										<p className="text-sm text-muted-foreground">
											Connection progress for the workspace-managed provider
											credentials and webhook verification path.
										</p>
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
							</div>
							<div className="space-y-6 flex flex-col grid gap-3 md:grid-cols-2 xl:grid-cols-3">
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
							</div>
						</section>

						<ProviderSecretsPanel
							onOverviewChange={applyOverview}
							overview={overview}
						/>
					</div>
				</TabsContent>

				<TabsContent value="developer">
					<div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
						<div className="flex flex-col gap-4">
							<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
								<div className="mb-6 space-y-1">
									<h2 className="text-xl font-semibold tracking-tight">
										Endpoint catalog
									</h2>
									<p className="text-sm text-muted-foreground">
										These are the live app, API, webhook, and docs entrypoints
										currently exposed from runtime configuration.
									</p>
								</div>
								<div className="space-y-6 flex flex-col gap-3">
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
								</div>
							</section>

							<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
								<div className="mb-6 space-y-1">
									<h2 className="text-xl font-semibold tracking-tight">
										Credential inventory
									</h2>
									<p className="text-sm text-muted-foreground">
										Provider secrets (Meta access token, Meta App Secret, verify
										token) are workspace-managed through the Provider tab.
										Platform bootstrap credentials use environment variables.
									</p>
								</div>
								<div className="space-y-6 flex flex-col grid gap-3 md:grid-cols-2">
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
								</div>
							</section>
						</div>

						<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="mb-6 space-y-1">
								<h2 className="text-xl font-semibold tracking-tight">
									Integration inventory
								</h2>
								<p className="text-sm text-muted-foreground">
									Track connector readiness for provider, CRM, marketing, and
									support surfaces. This persists at the workspace level.
								</p>
							</div>
							<div className="space-y-6 flex flex-col">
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
							</div>
						</section>
					</div>
				</TabsContent>

				<TabsContent value="api-keys">
					<ApiKeyManagementPanel />
				</TabsContent>

				<TabsContent value="operations">
					<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
						<div className="mb-6 space-y-1">
							<h2 className="text-xl font-semibold tracking-tight">
								Runtime event stream
							</h2>
							<p className="text-sm text-muted-foreground">
								Use the dedicated Operations view for near-real-time webhook,
								outbox, and audit activity.
							</p>
						</div>
						<div className="space-y-6 flex flex-col flex items-center justify-between gap-3">
							<p className="text-sm text-muted-foreground">
								This surface shows ingress, processing, and dispatch attempts.
							</p>
							<Button asChild>
								<a href="/operations" rel="noreferrer">
									<ShieldEllipsisIcon data-icon="inline-start" />
									Open Operations
								</a>
							</Button>
						</div>
					</section>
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
						<fieldset className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="flex flex-col sm:flex-row sm:items-start gap-4 flex-1">
								<div className="flex-1 space-y-1">
									<div className="flex items-center gap-3">
										<h2 className="text-sm font-medium text-foreground">
											Release discipline
										</h2>
										<Badge variant="outline">Safety</Badge>
									</div>
									<p className="text-sm text-muted-foreground">
										Release posture for staged cutover away from Charles.
									</p>
								</div>
								<div className="flex-1 sm:max-w-xs space-y-1 mt-2 sm:mt-0">
									<ul className="flex flex-col gap-2 text-sm text-muted-foreground">
										<li>
											Forward-only migration remains the baseline operational
											stance.
										</li>
										<li>
											Runtime-safe feature flags should gate destructive or
											incomplete surfaces across app, API, and worker.
										</li>
										<li>
											Compatibility stability and replayability stay ahead of
											broad campaign or journey expansion.
										</li>
									</ul>
								</div>
							</div>
						</fieldset>
						<fieldset className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
							<div className="flex flex-col sm:flex-row sm:items-start gap-4 flex-1">
								<div className="flex-1 space-y-1">
									<div className="flex items-center gap-3">
										<h2 className="text-sm font-medium text-foreground">
											Current priority posture
										</h2>
										<Badge variant="secondary">Delivery</Badge>
									</div>
									<p className="text-sm text-muted-foreground">
										What matters most before public contributor and partner
										expansion.
									</p>
								</div>
								<div className="flex-1 sm:max-w-xs space-y-1 mt-2 sm:mt-0">
									<ul className="flex flex-col gap-2 text-sm text-muted-foreground">
										<li>
											Durable runtime ownership, auth hardening, and provider
											truth outrank aesthetic polish.
										</li>
										<li>
											Developer-facing information architecture should reduce
											ambiguity about keys, APIs, and webhook roles.
										</li>
										<li>
											Documentation and product UI should tell the same story
											about how the platform is operated.
										</li>
									</ul>
								</div>
							</div>
						</fieldset>
					</div>
				</TabsContent>

				<TabsContent value="usage">
					<UsagePanel stats={usageStats} />
				</TabsContent>
				<TabsContent value="ai-providers">
					<LlmProvidersPanel />
				</TabsContent>
			</Tabs>
		</>
	);
};
