"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@repo/design-system/components/ui/alert-dialog";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	RadioGroup,
	RadioGroupItem,
} from "@repo/design-system/components/ui/radio-group";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { WorkspaceMemberRole } from "@repo/domain";
import {
	BotIcon,
	CheckCircle2Icon,
	Loader2Icon,
	RefreshCwIcon,
	TestTubeIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useMemo,
	useState,
	useTransition,
} from "react";
import { toast } from "sonner";

type ConnectorStatus = {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	readonly status: "configured" | "attention" | "planned";
	readonly endpointUrl: string;
	readonly notes: string;
	readonly tokenConfigured: boolean;
	readonly maskedToken?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

type GbAgentAccessMode = "all_members" | "allowlist";

type GbAgentProactiveTriggerMode = "all_inbound" | "flow_completion";

type GbAgentSettings = {
	readonly enabled: boolean;
	readonly draftReplyEnabled: boolean;
	readonly draftWithMeEnabled: boolean;
	readonly humanReviewPreviewEnabled: boolean;
	readonly accessMode: GbAgentAccessMode;
	readonly allowedUserIds: readonly string[];
	readonly proactiveDraftEnabled: boolean;
	readonly proactiveDraftDelaySeconds: number;
	readonly proactiveDraftLabelFilters: readonly string[];
	readonly proactiveDraftTriggerMode: GbAgentProactiveTriggerMode;
	readonly proactiveDraftTriggerKeywords: readonly string[];
	readonly proactiveDraftAutoSendFirst: boolean;
	readonly proactiveDraftAutoSendAllInbound: boolean;
	readonly proactiveDraftAutoSendMaxDepth: number;
	readonly proactiveDraftSuppressAfterHumanReplyMinutes: number;
	readonly proactiveDraftGenerationTimeoutSeconds: number;
	readonly proactiveDraftGenerationMaxRetries: number;
	readonly includeCustomerTravelContext: boolean;
};

type EligibleMember = {
	readonly userId: string;
	readonly email: string;
	readonly displayName: string;
	readonly role: WorkspaceMemberRole;
};

type ConnectorResponse = {
	readonly connector?: ConnectorStatus;
	readonly test?: {
		readonly ok: boolean;
		readonly status: number;
		readonly capabilitiesCount?: number;
		readonly error?: string;
	};
	readonly error?: string;
};

type SettingsResponse = {
	readonly settings?: GbAgentSettings;
	readonly members?: readonly EligibleMember[];
	readonly error?: string;
};

const emptySettings: GbAgentSettings = {
	enabled: false,
	draftReplyEnabled: true,
	draftWithMeEnabled: false,
	humanReviewPreviewEnabled: false,
	accessMode: "all_members",
	allowedUserIds: [],
	proactiveDraftEnabled: false,
	proactiveDraftDelaySeconds: 10,
	proactiveDraftLabelFilters: [],
	proactiveDraftTriggerMode: "all_inbound",
	proactiveDraftTriggerKeywords: [],
	proactiveDraftAutoSendFirst: false,
	proactiveDraftAutoSendAllInbound: false,
	proactiveDraftAutoSendMaxDepth: 1,
	proactiveDraftSuppressAfterHumanReplyMinutes: 10,
	proactiveDraftGenerationTimeoutSeconds: 300,
	proactiveDraftGenerationMaxRetries: 3,
	includeCustomerTravelContext: false,
};

const emptyConnector: ConnectorStatus = {
	id: "gb-customer-agent",
	name: "GB customer agent",
	enabled: false,
	status: "planned",
	endpointUrl: "",
	notes: "Draft-only external agent connector",
	tokenConfigured: false,
	validationStatus: "unknown",
};

const settingsEndpoint = "/api/settings/connectors/gb-agent/settings";
const connectorEndpoint = "/api/settings/connectors/gb-agent";
const retryFailedEndpoint = "/api/settings/connectors/gb-agent/retry-failed";

type RetryFailedResponse = {
	readonly redsRegenerated: number;
	readonly ambersAccepted: number;
	readonly blocked: {
		readonly opted_out: number;
		readonly human_review: number;
		readonly other: number;
	};
	readonly skipped: number;
};

const parseResponse = async <T,>(response: Response): Promise<T> => {
	const body = (await response.json()) as T & { error?: string };
	if (!response.ok) {
		throw new Error(body.error ?? "request_failed");
	}
	return body;
};

export const GbAgentSettingsPanel = () => {
	const t = useTranslations("settings.gbAgent");
	const [connector, setConnector] = useState<ConnectorStatus>(emptyConnector);
	const [settings, setSettings] = useState<GbAgentSettings>(emptySettings);
	const [members, setMembers] = useState<readonly EligibleMember[]>([]);
	const [endpointUrl, setEndpointUrl] = useState("");
	const [bearerToken, setBearerToken] = useState("");
	const [connectorEnabled, setConnectorEnabled] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [connectorMessage, setConnectorMessage] = useState<string | null>(null);
	const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [testConnection, setTestConnection] = useState(false);
	const [connectorPending, startConnectorTransition] = useTransition();
	const [settingsPending, startSettingsTransition] = useTransition();
	const [retryPending, startRetryTransition] = useTransition();
	const [retryConfirmOpen, setRetryConfirmOpen] = useState(false);

	const load = useCallback(() => {
		setLoading(true);
		setLoadError(null);
		void Promise.all([
			fetch(connectorEndpoint).then((response) =>
				parseResponse<ConnectorResponse>(response),
			),
			fetch(settingsEndpoint).then((response) =>
				parseResponse<SettingsResponse>(response),
			),
		])
			.then(([connectorBody, settingsBody]) => {
				const nextConnector = connectorBody.connector ?? emptyConnector;
				const nextSettings = settingsBody.settings ?? emptySettings;
				setConnector(nextConnector);
				setConnectorEnabled(nextConnector.enabled);
				setEndpointUrl(nextConnector.endpointUrl);
				setSettings(nextSettings);
				setMembers(settingsBody.members ?? []);
			})
			.catch((error) => {
				setLoadError(
					error instanceof Error ? error.message : t("errors.loadFailed"),
				);
			})
			.finally(() => setLoading(false));
	}, [t]);

	useEffect(() => {
		load();
	}, [load]);

	const selectedUserIds = useMemo(
		() => new Set(settings.allowedUserIds),
		[settings.allowedUserIds],
	);

	const updateSettings = (patch: Partial<GbAgentSettings>) => {
		setSettings((current) => ({ ...current, ...patch }));
		setSettingsMessage(null);
	};

	const toggleAllowedUser = (userId: string, checked: boolean) => {
		const next = new Set(settings.allowedUserIds);
		if (checked) {
			next.add(userId);
		} else {
			next.delete(userId);
		}
		updateSettings({ allowedUserIds: Array.from(next).sort() });
	};

	const saveConnector = () => {
		setConnectorMessage(null);
		startConnectorTransition(() => {
			void fetch(connectorEndpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled: connectorEnabled,
					endpointUrl,
					...(bearerToken.trim() ? { bearerToken: bearerToken.trim() } : {}),
					testConnection,
				}),
			})
				.then((response) => parseResponse<ConnectorResponse>(response))
				.then((body) => {
					if (body.connector) {
						setConnector(body.connector);
						setConnectorEnabled(body.connector.enabled);
						setEndpointUrl(body.connector.endpointUrl);
					}
					setBearerToken("");
					if (body.test) {
						const message = body.test.ok
							? t("connector.testSucceeded", {
									count: body.test.capabilitiesCount ?? 0,
								})
							: t("connector.testFailed", {
									status: body.test.status,
									error: body.test.error ?? "connection_failed",
								});
						setConnectorMessage(message);
						if (body.test.ok) {
							toast.success(message);
						} else {
							toast.error(message);
						}
					} else {
						const message = t("connector.saved");
						setConnectorMessage(message);
						toast.success(message);
					}
				})
				.catch((error) => {
					const message = t("errors.saveFailed", {
						error: error instanceof Error ? error.message : "request_failed",
					});
					setConnectorMessage(message);
					toast.error(message);
				});
		});
	};

	const retryFailed = () => {
		setRetryConfirmOpen(false);
		startRetryTransition(() => {
			void fetch(retryFailedEndpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			})
				.then((response) => parseResponse<RetryFailedResponse>(response))
				.then((body) => {
					toast.success(
						t("operations.retryFailed.success", {
							regenerated: body.redsRegenerated,
							sent: body.ambersAccepted,
							skipped: body.skipped + body.blocked.opted_out,
						}),
					);
				})
				.catch((error) => {
					toast.error(
						t("errors.saveFailed", {
							error: error instanceof Error ? error.message : "request_failed",
						}),
					);
				});
		});
	};

	const saveSettings = () => {
		setSettingsMessage(null);
		startSettingsTransition(() => {
			void fetch(settingsEndpoint, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled: settings.enabled,
					draftReplyEnabled: settings.draftReplyEnabled,
					draftWithMeEnabled: settings.draftWithMeEnabled,
					humanReviewPreviewEnabled: settings.humanReviewPreviewEnabled,
					accessMode: settings.accessMode,
					allowedUserIds:
						settings.accessMode === "allowlist" ? settings.allowedUserIds : [],
					proactiveDraftEnabled: settings.proactiveDraftEnabled,
					proactiveDraftDelaySeconds: settings.proactiveDraftDelaySeconds,
					proactiveDraftLabelFilters: settings.proactiveDraftLabelFilters,
					proactiveDraftTriggerMode: settings.proactiveDraftTriggerMode,
					proactiveDraftTriggerKeywords: settings.proactiveDraftTriggerKeywords,
					proactiveDraftAutoSendFirst: settings.proactiveDraftAutoSendFirst,
					proactiveDraftAutoSendAllInbound:
						settings.proactiveDraftAutoSendAllInbound,
					proactiveDraftAutoSendMaxDepth:
						settings.proactiveDraftAutoSendMaxDepth,
					proactiveDraftSuppressAfterHumanReplyMinutes:
						settings.proactiveDraftSuppressAfterHumanReplyMinutes,
					proactiveDraftGenerationTimeoutSeconds:
						settings.proactiveDraftGenerationTimeoutSeconds,
					proactiveDraftGenerationMaxRetries:
						settings.proactiveDraftGenerationMaxRetries,
					includeCustomerTravelContext: settings.includeCustomerTravelContext,
				}),
			})
				.then((response) => parseResponse<SettingsResponse>(response))
				.then((body) => {
					if (body.settings) setSettings(body.settings);
					if (body.members) setMembers(body.members);
					const message = t("settings.saved");
					setSettingsMessage(message);
					// The Save button lives at the bottom of a long, multi-section
					// form (access control, proactive draft, auto-send-first). A
					// confirmation rendered inline mid-page is easy to miss because
					// it's out of the operator's viewport when they click Save down
					// here — surface a toast next to the action so it's impossible
					// to miss regardless of scroll position.
					toast.success(message);
				})
				.catch((error) => {
					const message = t("errors.saveFailed", {
						error: error instanceof Error ? error.message : "request_failed",
					});
					setSettingsMessage(message);
					toast.error(message);
				});
		});
	};

	return (
		<div className="flex max-w-3xl flex-col gap-6">
			<div className="space-y-2">
				<div className="flex items-center gap-2">
					<BotIcon className="size-5 text-emerald-600" />
					<h2 className="font-semibold text-2xl tracking-tight">
						{t("title")}
					</h2>
				</div>
				<p className="text-muted-foreground text-sm">{t("description")}</p>
			</div>

			{loadError ? (
				<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm">
					{t("errors.loadFailedWithError", { error: loadError })}
				</div>
			) : null}

			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-start justify-between gap-3">
						<div>
							<CardTitle>{t("connector.title")}</CardTitle>
							<CardDescription>{t("connector.description")}</CardDescription>
						</div>
						<div className="flex flex-wrap justify-end gap-2">
							<Badge
								variant={
									connector.status === "configured" ? "default" : "outline"
								}
							>
								{t(`connector.status.${connector.status}`)}
							</Badge>
							<Badge
								variant={connector.tokenConfigured ? "default" : "outline"}
							>
								{connector.tokenConfigured
									? t("connector.tokenConfigured")
									: t("connector.tokenMissing")}
							</Badge>
						</div>
					</div>
				</CardHeader>
				<CardContent>
					<FieldGroup>
						<div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-3">
							<div className="space-y-1">
								<FieldLabel htmlFor="gb-agent-connector-enabled">
									{t("connector.enabledLabel")}
								</FieldLabel>
								<FieldDescription>
									{t("connector.enabledDescription")}
								</FieldDescription>
							</div>
							<Switch
								checked={connectorEnabled}
								disabled={loading || connectorPending}
								id="gb-agent-connector-enabled"
								onCheckedChange={setConnectorEnabled}
							/>
						</div>
						<Field>
							<FieldLabel htmlFor="gb-agent-endpoint-url">
								{t("connector.endpointLabel")}
							</FieldLabel>
							<Input
								disabled={loading || connectorPending}
								id="gb-agent-endpoint-url"
								onChange={(event) => setEndpointUrl(event.target.value)}
								placeholder="https://agent.example.com/api/agent/draft-run"
								value={endpointUrl}
							/>
							<FieldDescription>
								{t("connector.endpointDescription")}
							</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="gb-agent-bearer-token">
								{t("connector.tokenLabel")}
							</FieldLabel>
							<SecretInput
								disabled={loading || connectorPending}
								id="gb-agent-bearer-token"
								onChange={setBearerToken}
								placeholder={
									connector.maskedToken ??
									(connector.tokenConfigured
										? t("connector.tokenPlaceholderConfigured")
										: t("connector.tokenPlaceholder"))
								}
								value={bearerToken}
							/>
							<FieldDescription>
								{t("connector.tokenDescription")}
							</FieldDescription>
						</Field>
						<div className="flex items-start gap-3 rounded-lg border border-border/70 px-3 py-3 text-sm">
							<Checkbox
								checked={testConnection}
								disabled={loading || connectorPending}
								id="gb-agent-test-connection"
								onCheckedChange={(checked) =>
									setTestConnection(checked === true)
								}
							/>
							<span className="space-y-1">
								<label
									className="flex items-center gap-2 font-medium"
									htmlFor="gb-agent-test-connection"
								>
									<TestTubeIcon className="size-4" />
									{t("connector.testLabel")}
								</label>
								<span className="block text-muted-foreground text-xs">
									{t("connector.testDescription")}
								</span>
							</span>
						</div>
					</FieldGroup>
					{connectorMessage ? (
						<p className="mt-3 text-muted-foreground text-sm">
							{connectorMessage}
						</p>
					) : null}
				</CardContent>
				<CardFooter>
					<Button
						disabled={loading || connectorPending || !endpointUrl}
						onClick={saveConnector}
					>
						{connectorPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<CheckCircle2Icon className="size-4" />
						)}
						{connectorPending ? t("connector.saving") : t("connector.save")}
					</Button>
				</CardFooter>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle>{t("settings.title")}</CardTitle>
					<CardDescription>{t("settings.description")}</CardDescription>
				</CardHeader>
				<CardContent className="space-y-5">
					<div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-3">
						<div className="space-y-1">
							<FieldLabel htmlFor="gb-agent-workspace-enabled">
								{t("settings.workspaceEnabledLabel")}
							</FieldLabel>
							<FieldDescription>
								{t("settings.workspaceEnabledDescription")}
							</FieldDescription>
						</div>
						<Switch
							checked={settings.enabled}
							disabled={loading || settingsPending}
							id="gb-agent-workspace-enabled"
							onCheckedChange={(enabled) => updateSettings({ enabled })}
						/>
					</div>

					<section className="space-y-3">
						<div>
							<h3 className="font-medium text-sm">{t("modes.title")}</h3>
							<p className="text-muted-foreground text-sm">
								{t("modes.description")}
							</p>
						</div>
						{[
							{
								id: "gb-agent-draft-reply",
								key: "draftReplyEnabled" as const,
								title: t("modes.draftReply.title"),
								description: t("modes.draftReply.description"),
							},
							{
								id: "gb-agent-draft-with-me",
								key: "draftWithMeEnabled" as const,
								title: t("modes.draftWithMe.title"),
								description: t("modes.draftWithMe.description"),
							},
							{
								id: "gb-agent-human-review",
								key: "humanReviewPreviewEnabled" as const,
								title: t("modes.humanReview.title"),
								description: t("modes.humanReview.description"),
							},
						].map((mode) => (
							<div
								className="flex items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-3"
								key={mode.id}
							>
								<div className="space-y-1">
									<FieldLabel htmlFor={mode.id}>{mode.title}</FieldLabel>
									<FieldDescription>{mode.description}</FieldDescription>
								</div>
								<Switch
									checked={settings[mode.key]}
									disabled={loading || settingsPending}
									id={mode.id}
									onCheckedChange={(checked) =>
										updateSettings({ [mode.key]: checked })
									}
								/>
							</div>
						))}
					</section>

					<section className="space-y-3">
						<div>
							<h3 className="font-medium text-sm">{t("access.title")}</h3>
							<p className="text-muted-foreground text-sm">
								{t("access.description")}
							</p>
						</div>
						<RadioGroup
							className="gap-2"
							onValueChange={(value) =>
								updateSettings({ accessMode: value as GbAgentAccessMode })
							}
							value={settings.accessMode}
						>
							<div className="flex items-start gap-3 rounded-lg border border-border/70 px-3 py-3">
								<RadioGroupItem
									disabled={loading || settingsPending}
									id="gb-agent-access-all-members"
									value="all_members"
								/>
								<span className="space-y-1">
									<label
										className="block font-medium text-sm"
										htmlFor="gb-agent-access-all-members"
									>
										{t("access.allMembersLabel")}
									</label>
									<span className="block text-muted-foreground text-xs">
										{t("access.allMembersDescription")}
									</span>
								</span>
							</div>
							<div className="flex items-start gap-3 rounded-lg border border-border/70 px-3 py-3">
								<RadioGroupItem
									disabled={loading || settingsPending}
									id="gb-agent-access-allowlist"
									value="allowlist"
								/>
								<span className="space-y-1">
									<label
										className="block font-medium text-sm"
										htmlFor="gb-agent-access-allowlist"
									>
										{t("access.allowlistLabel")}
									</label>
									<span className="block text-muted-foreground text-xs">
										{t("access.allowlistDescription")}
									</span>
								</span>
							</div>
						</RadioGroup>

						{settings.accessMode === "allowlist" ? (
							<div className="space-y-2 rounded-lg border border-border/70 p-3">
								{members.length > 0 ? (
									members.map((member) => (
										<div
											className="flex items-start gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
											key={member.userId}
										>
											<Checkbox
												aria-label={t("access.allowMember", {
													name: member.displayName || member.email,
												})}
												checked={selectedUserIds.has(member.userId)}
												disabled={loading || settingsPending}
												id={`gb-agent-allow-${member.userId}`}
												onCheckedChange={(checked) =>
													toggleAllowedUser(member.userId, checked === true)
												}
											/>
											<span className="min-w-0 flex-1">
												<label
													className="block truncate font-medium text-sm"
													htmlFor={`gb-agent-allow-${member.userId}`}
												>
													{member.displayName || member.email}
												</label>
												<span className="block truncate text-muted-foreground text-xs">
													{member.email} · {t(`roles.${member.role}`)}
												</span>
											</span>
										</div>
									))
								) : (
									<p className="text-muted-foreground text-sm">
										{t("access.noMembers")}
									</p>
								)}
							</div>
						) : null}
					</section>

					<section className="space-y-3">
						<div>
							<h3 className="font-medium text-sm">
								{t("proactiveDraft.title")}
							</h3>
							<p className="text-muted-foreground text-sm">
								{t("proactiveDraft.description")}
							</p>
						</div>

						<div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-3">
							<div className="space-y-1">
								<FieldLabel htmlFor="gb-agent-proactive-draft-enabled">
									{t("proactiveDraft.enabledLabel")}
								</FieldLabel>
								<FieldDescription>
									{t("proactiveDraft.enabledDescription")}
								</FieldDescription>
							</div>
							<Switch
								checked={settings.proactiveDraftEnabled}
								disabled={loading || settingsPending}
								id="gb-agent-proactive-draft-enabled"
								onCheckedChange={(proactiveDraftEnabled) =>
									updateSettings({ proactiveDraftEnabled })
								}
							/>
						</div>

						{settings.proactiveDraftEnabled ? (
							<>
								<div className="space-y-2">
									<FieldLabel htmlFor="gb-agent-proactive-delay">
										{t("proactiveDraft.delayLabel")}
									</FieldLabel>
									<FieldDescription>
										{t("proactiveDraft.delayDescription")}
									</FieldDescription>
									<Input
										className="max-w-[120px]"
										disabled={loading || settingsPending}
										id="gb-agent-proactive-delay"
										max={300}
										min={0}
										onChange={(e) => {
											const v = Number.parseInt(e.target.value, 10);
											if (!Number.isNaN(v) && v >= 0 && v <= 300) {
												updateSettings({ proactiveDraftDelaySeconds: v });
											}
										}}
										type="number"
										value={settings.proactiveDraftDelaySeconds}
									/>
								</div>

								<div className="space-y-2">
									<FieldLabel htmlFor="gb-agent-proactive-label-filters">
										{t("proactiveDraft.labelFiltersLabel")}
									</FieldLabel>
									<FieldDescription>
										{t("proactiveDraft.labelFiltersDescription")}
									</FieldDescription>
									<Input
										disabled={loading || settingsPending}
										id="gb-agent-proactive-label-filters"
										onChange={(e) => {
											const raw = e.target.value;
											const parsed = raw
												.split(",")
												.map((s) => s.trim().toLowerCase())
												.filter(Boolean);
											updateSettings({ proactiveDraftLabelFilters: parsed });
										}}
										placeholder={t("proactiveDraft.labelFiltersPlaceholder")}
										value={settings.proactiveDraftLabelFilters.join(", ")}
									/>
								</div>

								<div className="space-y-2">
									<FieldLabel htmlFor="gb-agent-proactive-trigger-mode">
										{t("proactiveDraft.triggerModeLabel")}
									</FieldLabel>
									<FieldDescription>
										{t("proactiveDraft.triggerModeDescription")}
									</FieldDescription>
									<Select
										onValueChange={(value) =>
											updateSettings({
												proactiveDraftTriggerMode:
													value as GbAgentProactiveTriggerMode,
											})
										}
										value={settings.proactiveDraftTriggerMode}
									>
										<SelectTrigger
											className="max-w-xs"
											disabled={loading || settingsPending}
											id="gb-agent-proactive-trigger-mode"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="all_inbound">
												{t("proactiveDraft.triggerModeAllInbound")}
											</SelectItem>
											<SelectItem value="flow_completion">
												{t("proactiveDraft.triggerModeFlowCompletion")}
											</SelectItem>
										</SelectContent>
									</Select>
								</div>

								{settings.proactiveDraftTriggerMode === "flow_completion" ? (
									<div className="space-y-2">
										<FieldLabel htmlFor="gb-agent-proactive-trigger-keywords">
											{t("proactiveDraft.triggerKeywordsLabel")}
										</FieldLabel>
										<FieldDescription>
											{t("proactiveDraft.triggerKeywordsDescription")}
										</FieldDescription>
										<Input
											disabled={loading || settingsPending}
											id="gb-agent-proactive-trigger-keywords"
											onChange={(e) => {
												const parsed = e.target.value
													.split(",")
													.map((s) => s.trim())
													.filter(Boolean);
												updateSettings({
													proactiveDraftTriggerKeywords: parsed,
												});
											}}
											placeholder={t(
												"proactiveDraft.triggerKeywordsPlaceholder",
											)}
											value={settings.proactiveDraftTriggerKeywords.join(", ")}
										/>
									</div>
								) : null}

								<div className="flex items-center justify-between gap-4 rounded-lg border px-3 py-3">
									<div className="space-y-1">
										<FieldLabel htmlFor="gb-agent-include-customer-travel-context">
											{t("proactiveDraft.includeCustomerTravelContextLabel")}
										</FieldLabel>
										<FieldDescription>
											{t(
												"proactiveDraft.includeCustomerTravelContextDescription",
											)}
										</FieldDescription>
									</div>
									<Switch
										checked={settings.includeCustomerTravelContext}
										disabled={loading || settingsPending}
										id="gb-agent-include-customer-travel-context"
										onCheckedChange={(includeCustomerTravelContext) =>
											updateSettings({ includeCustomerTravelContext })
										}
									/>
								</div>

								<div className="flex items-center justify-between gap-4 rounded-lg border border-amber-500/40 px-3 py-3">
									<div className="space-y-1">
										<FieldLabel htmlFor="gb-agent-proactive-auto-send-first">
											{t("proactiveDraft.autoSendFirstLabel")}
										</FieldLabel>
										<FieldDescription className="text-amber-600">
											{t("proactiveDraft.autoSendFirstDescription")}
										</FieldDescription>
									</div>
									<Switch
										checked={settings.proactiveDraftAutoSendFirst}
										disabled={loading || settingsPending}
										id="gb-agent-proactive-auto-send-first"
										onCheckedChange={(proactiveDraftAutoSendFirst) =>
											updateSettings({ proactiveDraftAutoSendFirst })
										}
									/>
								</div>

								{settings.proactiveDraftAutoSendFirst ? (
									<>
										<div className="flex items-center justify-between gap-4 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-3">
											<div className="space-y-1">
												<FieldLabel htmlFor="gb-agent-proactive-auto-send-all-inbound">
													{t("proactiveDraft.autoSendAllInboundLabel")}
												</FieldLabel>
												<FieldDescription className="text-destructive">
													{t("proactiveDraft.autoSendAllInboundDescription")}
												</FieldDescription>
											</div>
											<Switch
												checked={settings.proactiveDraftAutoSendAllInbound}
												disabled={loading || settingsPending}
												id="gb-agent-proactive-auto-send-all-inbound"
												onCheckedChange={(proactiveDraftAutoSendAllInbound) =>
													updateSettings({ proactiveDraftAutoSendAllInbound })
												}
											/>
										</div>

										<div className="space-y-2 rounded-lg border border-amber-500/30 px-3 py-3">
											<FieldLabel htmlFor="gb-agent-proactive-auto-send-max-depth">
												{t("proactiveDraft.autoSendMaxDepthLabel")}
											</FieldLabel>
											<FieldDescription className="text-amber-600">
												{t("proactiveDraft.autoSendMaxDepthDescription")}
											</FieldDescription>
											<Select
												disabled={loading || settingsPending}
												onValueChange={(value) =>
													updateSettings({
														proactiveDraftAutoSendMaxDepth: Number(value),
													})
												}
												value={String(settings.proactiveDraftAutoSendMaxDepth)}
											>
												<SelectTrigger id="gb-agent-proactive-auto-send-max-depth">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													{[1, 2, 3, 4, 5, 10, 25].map((depth) => (
														<SelectItem key={depth} value={String(depth)}>
															{depth === 1
																? t("proactiveDraft.autoSendMaxDepthOne")
																: t("proactiveDraft.autoSendMaxDepthOption", {
																		count: depth,
																	})}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
										</div>
									</>
								) : null}

								<div className="space-y-2">
									<FieldLabel htmlFor="gb-agent-proactive-suppress-after-human-reply">
										{t("proactiveDraft.suppressAfterHumanReplyLabel")}
									</FieldLabel>
									<FieldDescription>
										{t("proactiveDraft.suppressAfterHumanReplyDescription")}
									</FieldDescription>
									<Input
										className="max-w-[120px]"
										disabled={loading || settingsPending}
										id="gb-agent-proactive-suppress-after-human-reply"
										max={1440}
										min={0}
										onChange={(e) => {
											const v = Number.parseInt(e.target.value, 10);
											if (!Number.isNaN(v) && v >= 0 && v <= 1440) {
												updateSettings({
													proactiveDraftSuppressAfterHumanReplyMinutes: v,
												});
											}
										}}
										type="number"
										value={
											settings.proactiveDraftSuppressAfterHumanReplyMinutes
										}
									/>
								</div>

								<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
									<div className="space-y-2">
										<FieldLabel htmlFor="gb-agent-proactive-generation-timeout">
											{t("proactiveDraft.generationTimeoutLabel")}
										</FieldLabel>
										<FieldDescription>
											{t("proactiveDraft.generationTimeoutDescription")}
										</FieldDescription>
										<Input
											className="max-w-[140px]"
											disabled={loading || settingsPending}
											id="gb-agent-proactive-generation-timeout"
											max={600}
											min={30}
											onChange={(e) => {
												const v = Number.parseInt(e.target.value, 10);
												if (!Number.isNaN(v) && v >= 30 && v <= 600) {
													updateSettings({
														proactiveDraftGenerationTimeoutSeconds: v,
													});
												}
											}}
											step={10}
											type="number"
											value={settings.proactiveDraftGenerationTimeoutSeconds}
										/>
									</div>
									<div className="space-y-2">
										<FieldLabel htmlFor="gb-agent-proactive-generation-max-retries">
											{t("proactiveDraft.generationMaxRetriesLabel")}
										</FieldLabel>
										<FieldDescription>
											{t("proactiveDraft.generationMaxRetriesDescription")}
										</FieldDescription>
										<Input
											className="max-w-[120px]"
											disabled={loading || settingsPending}
											id="gb-agent-proactive-generation-max-retries"
											max={6}
											min={0}
											onChange={(e) => {
												const v = Number.parseInt(e.target.value, 10);
												if (!Number.isNaN(v) && v >= 0 && v <= 6) {
													updateSettings({
														proactiveDraftGenerationMaxRetries: v,
													});
												}
											}}
											type="number"
											value={settings.proactiveDraftGenerationMaxRetries}
										/>
									</div>
								</div>
							</>
						) : null}
					</section>
				</CardContent>

				<CardFooter className="flex flex-col items-start gap-2">
					<Button disabled={loading || settingsPending} onClick={saveSettings}>
						{settingsPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<CheckCircle2Icon className="size-4" />
						)}
						{settingsPending ? t("settings.saving") : t("settings.save")}
					</Button>
					{settingsMessage ? (
						<p className="text-muted-foreground text-sm">{settingsMessage}</p>
					) : null}
				</CardFooter>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>{t("operations.title")}</CardTitle>
					<CardDescription>{t("operations.description")}</CardDescription>
				</CardHeader>
				<CardContent className="space-y-2">
					<p className="font-medium text-sm">
						{t("operations.retryFailed.title")}
					</p>
					<p className="text-muted-foreground text-sm">
						{t("operations.retryFailed.description")}
					</p>
				</CardContent>
				<CardFooter>
					<Button
						disabled={loading || retryPending}
						onClick={() => setRetryConfirmOpen(true)}
						type="button"
						variant="outline"
					>
						{retryPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<RefreshCwIcon className="size-4" />
						)}
						{retryPending
							? t("operations.retryFailed.running")
							: t("operations.retryFailed.button")}
					</Button>
				</CardFooter>
			</Card>

			<AlertDialog onOpenChange={setRetryConfirmOpen} open={retryConfirmOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{t("operations.retryFailed.confirmTitle")}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{t("operations.retryFailed.confirmDescription")}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={retryPending}>
							{t("operations.retryFailed.confirmCancel")}
						</AlertDialogCancel>
						<AlertDialogAction disabled={retryPending} onClick={retryFailed}>
							{t("operations.retryFailed.confirmConfirm")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
};
