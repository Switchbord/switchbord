"use client";

import type {
	InboundWebhookConfig,
	InboundWebhookRun,
	WorkflowDefinition,
} from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { Template } from "@repo/domain";
import {
	ArrowRightIcon,
	CheckIcon,
	CopyIcon,
	PlusIcon,
	RefreshCwIcon,
	Trash2Icon,
	WebhookIcon,
	WorkflowIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useMemo,
	useState,
	useTransition,
} from "react";
import { formatDate } from "@/lib/format-date";
import {
	buildInboundWebhookMapping,
	buildWebhookMappingPreview,
	createLiteralSource,
	createPathSource,
	DEFAULT_WEBHOOK_SAMPLE_PAYLOAD,
	extractWebhookTemplateRequirements,
	type MappingSource,
	type MappingSourceMode,
	parseWebhookSamplePayload,
	summarizeTemplateLabel,
	type WebhookMappingValidationIssue,
	type WebhookTemplateRequirement,
} from "@/lib/inbound-webhooks/mapping-builder";

type ListResponse = {
	configs?: InboundWebhookConfig[];
	runs?: InboundWebhookRun[];
	templates?: Template[];
	workflows?: WorkflowDefinition[];
	error?: string;
};

type TestState =
	| { status: "idle" }
	| { status: "valid"; preview: Record<string, unknown> }
	| { status: "invalid"; issues: readonly WebhookMappingValidationIssue[] };

const endpointFor = (slug: string) => {
	if (typeof window === "undefined") {
		return `/api/v1/inbound-webhooks/${slug}`;
	}
	const apiOrigin =
		process.env.NEXT_PUBLIC_API_URL ??
		window.location.origin.replace(":3000", ":3002");
	return `${apiOrigin}/api/v1/inbound-webhooks/${slug}`;
};

const redactPreview = (value: unknown): unknown => {
	if (typeof value === "string") {
		if (/^\+?\d{8,15}$/.test(value.replace(/[\s-]/g, ""))) {
			return `${value.slice(0, 4)}…${value.slice(-2)}`;
		}
		if (value.length > 120) {
			return `${value.slice(0, 117)}…`;
		}
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((entry) => redactPreview(entry));
	}
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
				key,
				redactPreview(entry),
			]),
		);
	}
	return value;
};

const stringifyPreview = (value: unknown) =>
	JSON.stringify(redactPreview(value), null, 2);

const defaultSourceForRequirement = (
	requirement: WebhookTemplateRequirement,
): MappingSource => {
	if (requirement.key === "header.document.link") {
		return createPathSource("receipt.pdf");
	}
	if (requirement.key === "header.document.filename") {
		return createLiteralSource("receipt.pdf");
	}
	if (requirement.kind === "button_url") {
		return createPathSource("receipt.link");
	}
	const position = requirement.key.split(".").at(-1) ?? "1";
	return createPathSource(
		position === "1" ? "receipt.number" : "receipt.amount",
	);
};

const sourcePlaceholder = (source: MappingSource) => {
	if (source.mode === "path") return "receipt.number";
	if (source.mode === "json") return '{"key":"value"}';
	return "Static value";
};

const parseMappingText = (text: string): Record<string, string> | null => {
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		return Object.fromEntries(
			Object.entries(parsed as Record<string, unknown>).filter(
				(entry): entry is [string, string] => typeof entry[1] === "string",
			),
		);
	} catch {
		return null;
	}
};

const mappingDisplayValue = (config: InboundWebhookConfig) =>
	Object.keys(config.mapping ?? {}).length > 0
		? JSON.stringify(config.mapping, null, 2)
		: "{}";

export const InboundWebhookConfigurator = () => {
	const workflowsBridgeT = useTranslations("inboundWebhooks.workflowsBridge");
	const [configs, setConfigs] = useState<InboundWebhookConfig[]>([]);
	const [runs, setRuns] = useState<InboundWebhookRun[]>([]);
	const [templates, setTemplates] = useState<Template[]>([]);
	const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [showCreateDialog, setShowCreateDialog] = useState(false);
	const [createdSecret, setCreatedSecret] = useState<string | null>(null);
	const [copiedValue, setCopiedValue] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState("");
	const [recipientSource, setRecipientSource] = useState<MappingSource>(
		createPathSource("customer.phone"),
	);
	const [externalIdSource, setExternalIdSource] = useState<MappingSource>(
		createPathSource("receipt.id"),
	);
	const [requirementSources, setRequirementSources] = useState<
		Record<string, MappingSource>
	>({});
	const [samplePayloadText, setSamplePayloadText] = useState(
		DEFAULT_WEBHOOK_SAMPLE_PAYLOAD,
	);
	const [mappingText, setMappingText] = useState("{}");
	const [showAdvancedJson, setShowAdvancedJson] = useState(false);
	const [selectedWorkflowId, setSelectedWorkflowId] = useState("legacy");
	const [dryRun, setDryRun] = useState(true);
	const [isEnabled, setIsEnabled] = useState(false);
	const [testState, setTestState] = useState<TestState>({ status: "idle" });
	const [, startTransition] = useTransition();

	const approvedUtilityTemplates = useMemo(
		() =>
			templates.filter(
				(template) =>
					template.status === "approved" && template.category === "utility",
			),
		[templates],
	);

	const selectedTemplate = useMemo(
		() =>
			approvedUtilityTemplates.find(
				(template) => template.id === selectedTemplateId,
			) ?? approvedUtilityTemplates[0],
		[approvedUtilityTemplates, selectedTemplateId],
	);

	const requirements = useMemo(
		() =>
			selectedTemplate
				? extractWebhookTemplateRequirements(selectedTemplate)
				: [],
		[selectedTemplate],
	);

	const compiledMapping = useMemo(() => {
		if (!selectedTemplate) return {};
		const builderMapping = buildInboundWebhookMapping({
			recipient: recipientSource,
			templateName: createLiteralSource(selectedTemplate.name),
			templateLocale: createLiteralSource(selectedTemplate.locale),
			externalId: externalIdSource,
			requirements,
			requirementSources,
		});
		if (!showAdvancedJson) return builderMapping;
		return parseMappingText(mappingText) ?? builderMapping;
	}, [
		externalIdSource,
		mappingText,
		recipientSource,
		requirementSources,
		requirements,
		selectedTemplate,
		showAdvancedJson,
	]);

	const runsByConfig = useMemo(() => {
		const grouped = new Map<string, InboundWebhookRun[]>();
		for (const run of runs) {
			grouped.set(run.configId, [...(grouped.get(run.configId) ?? []), run]);
		}
		return grouped;
	}, [runs]);

	const fetchConfigs = useCallback(() => {
		setLoading(true);
		void fetch("/api/settings/inbound-webhooks")
			.then(async (response) => {
				const body = (await response.json()) as ListResponse;
				if (!response.ok || !body.configs) {
					throw new Error(body.error ?? "load_failed");
				}
				setConfigs(body.configs);
				setRuns(body.runs ?? []);
				setTemplates(body.templates ?? []);
				setWorkflows(body.workflows ?? []);
				setError(null);
			})
			.catch((fetchError) => {
				setError(
					fetchError instanceof Error
						? fetchError.message
						: "Failed to load inbound webhooks",
				);
			})
			.finally(() => setLoading(false));
	}, []);

	useEffect(() => {
		fetchConfigs();
	}, [fetchConfigs]);

	useEffect(() => {
		if (!selectedTemplateId && approvedUtilityTemplates[0]) {
			setSelectedTemplateId(approvedUtilityTemplates[0].id);
		}
	}, [approvedUtilityTemplates, selectedTemplateId]);

	useEffect(() => {
		setRequirementSources((current) => {
			const next: Record<string, MappingSource> = {};
			for (const requirement of requirements) {
				next[requirement.key] =
					current[requirement.key] ?? defaultSourceForRequirement(requirement);
			}
			return next;
		});
		setTestState({ status: "idle" });
	}, [requirements]);

	useEffect(() => {
		if (!showAdvancedJson) {
			setMappingText(JSON.stringify(compiledMapping, null, 2));
		}
		setTestState({ status: "idle" });
	}, [compiledMapping, showAdvancedJson]);

	const copyToClipboard = (value: string, key: string) => {
		void navigator.clipboard.writeText(value).then(() => {
			setCopiedValue(key);
			window.setTimeout(() => setCopiedValue(null), 1600);
		});
	};

	const resetCreateForm = () => {
		setName("");
		setSelectedTemplateId(approvedUtilityTemplates[0]?.id ?? "");
		setRecipientSource(createPathSource("customer.phone"));
		setExternalIdSource(createPathSource("receipt.id"));
		setRequirementSources({});
		setSamplePayloadText(DEFAULT_WEBHOOK_SAMPLE_PAYLOAD);
		setMappingText("{}");
		setShowAdvancedJson(false);
		setSelectedWorkflowId("legacy");
		setDryRun(true);
		setIsEnabled(false);
		setTestState({ status: "idle" });
	};

	const closeCreateDialog = () => {
		setShowCreateDialog(false);
		setCreatedSecret(null);
		resetCreateForm();
	};

	const updateRequirementSource = (
		key: string,
		patch: Partial<MappingSource>,
	) => {
		setRequirementSources((current) => ({
			...current,
			[key]: { ...(current[key] ?? createPathSource()), ...patch },
		}));
	};

	const runPreview = () => {
		const parsed = parseWebhookSamplePayload(samplePayloadText);
		if (!parsed.ok) {
			setTestState({
				status: "invalid",
				issues: [
					{
						field: "samplePayload",
						code: "invalid_json",
						message: parsed.message,
					},
				],
			});
			return false;
		}
		if (!selectedTemplate) {
			setTestState({
				status: "invalid",
				issues: [
					{
						field: "template",
						code: "missing_template",
						message: "Select an approved Utility template.",
					},
				],
			});
			return false;
		}
		if (showAdvancedJson && !parseMappingText(mappingText)) {
			setTestState({
				status: "invalid",
				issues: [
					{
						field: "mapping",
						code: "invalid_mapping_json",
						message: "Advanced mapping must be a JSON object of string values.",
					},
				],
			});
			return false;
		}
		const preview = buildWebhookMappingPreview({
			mapping: compiledMapping,
			templateName: selectedTemplate.name,
			templateLocale: selectedTemplate.locale,
			allowedTemplateNames: [selectedTemplate.name],
			requirements,
			samplePayload: parsed.value,
			dryRun: true,
		});
		setTestState(
			preview.ok
				? { status: "valid", preview: preview.preview }
				: { status: "invalid", issues: preview.issues },
		);
		return preview.ok;
	};

	const liveReady = testState.status === "valid";

	const handleCreate = () => {
		if (!selectedTemplate) {
			setError(
				"Select an approved Utility template before creating a webhook.",
			);
			return;
		}
		const previewOk = runPreview();
		if (!previewOk) {
			setError("Fix the dry-run preview issues before creating this webhook.");
			return;
		}

		startTransition(() => {
			void fetch("/api/settings/inbound-webhooks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					templateName: selectedTemplate.name,
					templateLocale: selectedTemplate.locale,
					allowedTemplateNames: [selectedTemplate.name],
					mapping: compiledMapping,
					workflowId:
						selectedWorkflowId === "legacy" ? null : selectedWorkflowId,
					dryRun,
					isEnabled: liveReady ? isEnabled : false,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						config?: InboundWebhookConfig;
						secret?: string;
						error?: string;
					};
					if (!response.ok || !body.config || !body.secret) {
						throw new Error(body.error ?? "create_failed");
					}
					setConfigs((current) => [
						body.config as InboundWebhookConfig,
						...current,
					]);
					setCreatedSecret(body.secret);
					setError(null);
				})
				.catch((createError) => {
					setError(
						createError instanceof Error
							? createError.message
							: "Failed to create inbound webhook",
					);
				});
		});
	};

	const deleteConfig = (configId: string) => {
		startTransition(() => {
			void fetch(`/api/settings/inbound-webhooks/${configId}`, {
				method: "DELETE",
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json()) as { error?: string };
						throw new Error(body.error ?? "delete_failed");
					}
					setConfigs((current) =>
						current.filter((item) => item.id !== configId),
					);
				})
				.catch((deleteError) => {
					setError(
						deleteError instanceof Error
							? deleteError.message
							: "Failed to delete inbound webhook",
					);
				});
		});
	};

	return (
		<div className="grid gap-4">
			<Card className="border-border/70 bg-muted/20">
				<CardHeader>
					<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
						<div className="flex gap-3">
							<div className="mt-1 rounded-lg border border-border/70 bg-background p-2">
								<WorkflowIcon className="size-4 text-foreground" />
							</div>
							<div className="space-y-1">
								<CardTitle className="text-base">
									{workflowsBridgeT("title")}
								</CardTitle>
								<CardDescription>
									{workflowsBridgeT("description")}
								</CardDescription>
							</div>
						</div>
						<Button asChild variant="outline">
							<Link href={"/workflows" as Route}>
								{workflowsBridgeT("cta")}
								<ArrowRightIcon data-icon="inline-end" />
							</Link>
						</Button>
					</div>
				</CardHeader>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center justify-between gap-3">
						<div className="space-y-1">
							<CardTitle>Webhooks & API</CardTitle>
							<CardDescription>
								Configure tenant-scoped inbound webhooks that map external
								events into transactional template send requests. New webhooks
								default to disabled and dry-run.
							</CardDescription>
						</div>
						<div className="flex gap-2">
							<Button onClick={fetchConfigs} size="sm" variant="outline">
								<RefreshCwIcon data-icon="inline-start" />
								Refresh
							</Button>
							<Button onClick={() => setShowCreateDialog(true)} size="sm">
								<PlusIcon data-icon="inline-start" />
								Create webhook
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent className="grid gap-4">
					{error ? (
						<div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
							{error}
						</div>
					) : null}

					{loading ? (
						<p className="text-sm text-muted-foreground">Loading webhooks…</p>
					) : configs.length === 0 ? (
						<div className="flex flex-col items-center gap-3 py-8 text-center">
							<WebhookIcon className="size-8 text-muted-foreground" />
							<p className="text-sm text-muted-foreground">
								No inbound webhooks yet. Create one to generate an endpoint URL
								and one-time signing secret for HMAC-only requests.
							</p>
						</div>
					) : (
						<div className="grid gap-4">
							{configs.map((config) => {
								const endpoint = endpointFor(config.slug);
								const configRuns = runsByConfig.get(config.id) ?? [];
								const canEnable = !config.isEnabled && config.dryRun;
								return (
									<div
										className="grid gap-3 rounded-xl border border-border/70 p-4"
										key={config.id}
									>
										<div className="flex items-start justify-between gap-4">
											<div className="min-w-0 space-y-1">
												<div className="flex flex-wrap items-center gap-2">
													<span className="font-medium">{config.name}</span>
													<Badge
														variant={config.isEnabled ? "secondary" : "outline"}
													>
														{config.isEnabled ? "Enabled" : "Disabled"}
													</Badge>
													<Badge
														variant={config.dryRun ? "outline" : "secondary"}
													>
														{config.dryRun ? "Dry-run" : "Live queue"}
													</Badge>
												</div>
												<p className="break-all font-mono text-xs text-muted-foreground">
													{endpoint}
												</p>
												<p className="text-xs text-muted-foreground">
													Secret prefix {config.secretPrefix}… · Template{" "}
													{config.templateName ?? "mapped from payload"} ·
													Created {formatDate(config.createdAt)}
												</p>
												{config.workflowId ? (
													<p className="text-xs text-muted-foreground">
														Workflow trigger linked: {config.workflowId}
													</p>
												) : null}
											</div>
											<div className="flex shrink-0 flex-wrap gap-2">
												<Button
													onClick={() =>
														copyToClipboard(endpoint, `${config.id}-url`)
													}
													size="sm"
													variant="outline"
												>
													{copiedValue === `${config.id}-url` ? (
														<CheckIcon data-icon="inline-start" />
													) : (
														<CopyIcon data-icon="inline-start" />
													)}
													Copy URL
												</Button>
												<Button disabled size="sm" variant="outline">
													Live controls locked
												</Button>
												<Button
													onClick={() => deleteConfig(config.id)}
													size="sm"
													variant="destructive"
												>
													<Trash2Icon data-icon="inline-start" />
													Delete
												</Button>
											</div>
										</div>
										{canEnable ? (
											<p className="text-xs text-muted-foreground">
												Live enablement remains server-locked until a future
												run-log verified dry-run promotion flow lands.
											</p>
										) : null}
										<div className="rounded-lg bg-muted/40 p-3">
											<p className="mb-2 text-xs font-medium text-muted-foreground">
												Latest runs
											</p>
											{configRuns.length === 0 ? (
												<p className="text-xs text-muted-foreground">
													No runs recorded.
												</p>
											) : (
												<div className="grid gap-2">
													{configRuns.slice(0, 3).map((run) => (
														<div
															className="flex flex-wrap items-center gap-2 text-xs"
															key={run.id}
														>
															<Badge
																variant={
																	run.status === "failed"
																		? "destructive"
																		: "outline"
																}
															>
																{run.status}
															</Badge>
															<span className="text-muted-foreground">
																{formatDate(run.createdAt)}
															</span>
															{run.errorCode ? (
																<span className="text-destructive">
																	{run.errorCode}
																</span>
															) : null}
														</div>
													))}
												</div>
											)}
										</div>
										<details className="rounded-lg border border-border/60 p-3">
											<summary className="cursor-pointer text-xs font-medium text-muted-foreground">
												Advanced mapping JSON
											</summary>
											<pre className="mt-3 overflow-auto whitespace-pre-wrap text-xs">
												{mappingDisplayValue(config)}
											</pre>
										</details>
									</div>
								);
							})}
						</div>
					)}
				</CardContent>
			</Card>

			<Dialog onOpenChange={closeCreateDialog} open={showCreateDialog}>
				<DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
					{createdSecret ? (
						<>
							<DialogHeader>
								<DialogTitle>Webhook created</DialogTitle>
								<DialogDescription>
									Copy this signing secret now. It is stored as a hash, will not
									be shown again, and should only be used to sign requests.
								</DialogDescription>
							</DialogHeader>
							<div className="grid gap-4">
								<div className="rounded-lg border border-border bg-muted/60 p-4">
									<p className="break-all font-mono text-sm">{createdSecret}</p>
								</div>
								<Button
									onClick={() =>
										copyToClipboard(createdSecret, "created-secret")
									}
									variant={
										copiedValue === "created-secret" ? "secondary" : "default"
									}
								>
									{copiedValue === "created-secret" ? (
										<CheckIcon data-icon="inline-start" />
									) : (
										<CopyIcon data-icon="inline-start" />
									)}
									Copy secret
								</Button>
							</div>
						</>
					) : (
						<>
							<DialogHeader>
								<DialogTitle>Create inbound webhook</DialogTitle>
								<DialogDescription>
									Generate a timestamped HMAC-only endpoint, then use the guided
									builder to map your payload into a transactional template
									request. Live mode stays locked until the dry-run preview
									validates.
								</DialogDescription>
							</DialogHeader>

							<FieldGroup>
								<div className="grid gap-4 rounded-xl border border-border/70 p-4">
									<div>
										<p className="text-sm font-medium">
											Step 1. Choose the webhook and template
										</p>
										<p className="text-xs text-muted-foreground">
											Only approved Utility templates are available for
											transactional webhooks.
										</p>
									</div>
									<div className="grid gap-4 md:grid-cols-2">
										<Field>
											<FieldLabel htmlFor="webhook-name">Name</FieldLabel>
											<Input
												id="webhook-name"
												onChange={(event) => setName(event.target.value)}
												placeholder="Receipt webhook"
												value={name}
											/>
										</Field>
										<Field>
											<FieldLabel htmlFor="template-select">
												Template
											</FieldLabel>
											<Select
												disabled={approvedUtilityTemplates.length === 0}
												onValueChange={(value) => setSelectedTemplateId(value)}
												value={selectedTemplate?.id ?? ""}
											>
												<SelectTrigger id="template-select">
													<SelectValue placeholder="Select approved Utility template" />
												</SelectTrigger>
												<SelectContent>
													{approvedUtilityTemplates.map((template) => (
														<SelectItem key={template.id} value={template.id}>
															{summarizeTemplateLabel(template)}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											{approvedUtilityTemplates.length === 0 ? (
												<FieldError>
													No approved Utility templates are available. Sync or
													approve a template first.
												</FieldError>
											) : null}
										</Field>
									</div>
									<Field>
										<FieldLabel htmlFor="workflow-select">
											Workflow bridge
										</FieldLabel>
										<Select
											onValueChange={setSelectedWorkflowId}
											value={selectedWorkflowId}
										>
											<SelectTrigger id="workflow-select">
												<SelectValue placeholder="Choose workflow bridge" />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value="legacy">
													Legacy webhook template send
												</SelectItem>
												{workflows.map((workflow) => (
													<SelectItem key={workflow.id} value={workflow.id}>
														{workflow.name} · {workflow.status}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<FieldDescription>
											Linking a workflow keeps HMAC/idempotency on the webhook
											but records a dry-run workflow run instead of using the
											legacy direct template-send path.
										</FieldDescription>
									</Field>
								</div>

								<div className="grid gap-4 rounded-xl border border-border/70 p-4">
									<div>
										<p className="text-sm font-medium">
											Step 2. Map required fields
										</p>
										<p className="text-xs text-muted-foreground">
											Use dot paths like receipt.number, or switch a field to
											literal for static values.
										</p>
									</div>
									<div className="grid gap-4 md:grid-cols-2">
										<MappingSourceField
											description="Phone number in E.164 format."
											id="recipient-source"
											label="Recipient phone"
											onChange={setRecipientSource}
											required
											source={recipientSource}
										/>
										<MappingSourceField
											description="Optional idempotency key or external receipt ID."
											id="external-id-source"
											label="External ID"
											onChange={setExternalIdSource}
											source={externalIdSource}
										/>
									</div>
									{requirements.length === 0 ? (
										<p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
											This template has no body, URL button, or document header
											variables.
										</p>
									) : (
										<div className="grid gap-4 md:grid-cols-2">
											{requirements.map((requirement) => (
												<MappingSourceField
													description={requirement.hint}
													id={`requirement-${requirement.key}`}
													key={requirement.key}
													label={requirement.label}
													onChange={(source) =>
														updateRequirementSource(requirement.key, source)
													}
													required={requirement.required}
													source={
														requirementSources[requirement.key] ??
														defaultSourceForRequirement(requirement)
													}
												/>
											))}
										</div>
									)}
								</div>

								<div className="grid gap-4 rounded-xl border border-border/70 p-4">
									<div>
										<p className="text-sm font-medium">
											Step 3. Test with a sample payload
										</p>
										<p className="text-xs text-muted-foreground">
											The preview resolves your mappings without sending a
											message.
										</p>
									</div>
									<div className="grid gap-4 lg:grid-cols-2">
										<Field>
											<FieldLabel htmlFor="sample-payload">
												Sample payload
											</FieldLabel>
											<Textarea
												className="min-h-64 font-mono text-xs"
												id="sample-payload"
												onChange={(event) =>
													setSamplePayloadText(event.target.value)
												}
												value={samplePayloadText}
											/>
										</Field>
										<div className="grid gap-3">
											<div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
												<div>
													<p className="text-sm font-medium">Dry-run preview</p>
													<p className="text-xs text-muted-foreground">
														Required values and document links must validate
														first.
													</p>
												</div>
												<Button
													onClick={runPreview}
													type="button"
													variant="outline"
												>
													Run dry-run preview
												</Button>
											</div>
											{testState.status === "invalid" ? (
												<div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
													<p className="font-medium">Preview needs attention</p>
													<ul className="mt-2 list-disc space-y-1 pl-5">
														{testState.issues.map((issue) => (
															<li key={`${issue.field}-${issue.code}`}>
																{issue.message}
															</li>
														))}
													</ul>
												</div>
											) : null}
											{testState.status === "valid" ? (
												<div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-emerald-700 dark:text-emerald-300">
													Dry-run preview passed. Live enablement is now
													available.
												</div>
											) : null}
											<pre className="max-h-80 overflow-auto rounded-lg bg-muted/60 p-3 text-xs">
												{testState.status === "valid"
													? stringifyPreview(testState.preview)
													: stringifyPreview({
															mapping: compiledMapping,
															template: selectedTemplate
																? {
																		name: selectedTemplate.name,
																		locale: selectedTemplate.locale,
																	}
																: null,
														})}
											</pre>
										</div>
									</div>
								</div>

								<div className="grid gap-3 rounded-xl border border-border/70 p-4">
									<div className="flex items-center justify-between gap-3">
										<div>
											<p className="text-sm font-medium">
												Advanced JSON mapping
											</p>
											<p className="text-xs text-muted-foreground">
												Optional escape hatch. Guided fields remain the default.
											</p>
										</div>
										<Switch
											checked={showAdvancedJson}
											onCheckedChange={setShowAdvancedJson}
										/>
									</div>
									{showAdvancedJson ? (
										<Field>
											<FieldLabel htmlFor="mapping-json">
												Mapping JSON
											</FieldLabel>
											<Textarea
												className="min-h-48 font-mono text-xs"
												id="mapping-json"
												onChange={(event) => setMappingText(event.target.value)}
												value={mappingText}
											/>
										</Field>
									) : null}
								</div>

								<div className="grid gap-3 rounded-xl border border-border/70 p-4">
									<div className="flex items-center gap-2 text-sm">
										<Checkbox
											checked={dryRun}
											id="webhook-dry-run"
											onCheckedChange={(value) => setDryRun(Boolean(value))}
										/>
										<FieldLabel htmlFor="webhook-dry-run">
											Dry-run only
										</FieldLabel>
									</div>
									<div className="flex items-center gap-2 text-sm">
										<Checkbox
											checked={isEnabled && liveReady}
											disabled={!liveReady}
											id="webhook-enabled"
											onCheckedChange={(value) => setIsEnabled(Boolean(value))}
										/>
										<FieldLabel htmlFor="webhook-enabled">
											Enable endpoint immediately
										</FieldLabel>
									</div>
									{!liveReady ? (
										<FieldDescription>
											Run a passing dry-run preview before live enablement is
											allowed.
										</FieldDescription>
									) : null}
								</div>
							</FieldGroup>
							<div className="mt-4 flex justify-end gap-2">
								<Button onClick={closeCreateDialog} variant="outline">
									Cancel
								</Button>
								<Button
									disabled={!name.trim() || !selectedTemplate || !liveReady}
									onClick={handleCreate}
								>
									Create webhook
								</Button>
							</div>
						</>
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
};

const MappingSourceField = ({
	description,
	id,
	label,
	onChange,
	required,
	source,
}: {
	readonly description?: string;
	readonly id: string;
	readonly label: string;
	readonly onChange: (source: MappingSource) => void;
	readonly required?: boolean;
	readonly source: MappingSource;
}) => {
	const setMode = (mode: MappingSourceMode) => onChange({ ...source, mode });
	const setValue = (value: string) => onChange({ ...source, value });
	return (
		<Field>
			<FieldLabel htmlFor={id}>
				{label}
				{required ? <span className="text-destructive"> *</span> : null}
			</FieldLabel>
			<div className="grid grid-cols-[120px_1fr] gap-2">
				<Select onValueChange={setMode} value={source.mode}>
					<SelectTrigger aria-label={`${label} source`}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="path">Payload path</SelectItem>
						<SelectItem value="literal">Literal</SelectItem>
						<SelectItem value="json">JSON</SelectItem>
					</SelectContent>
				</Select>
				<Input
					id={id}
					onChange={(event) => setValue(event.target.value)}
					placeholder={sourcePlaceholder(source)}
					value={source.value}
				/>
			</div>
			{description ? <FieldDescription>{description}</FieldDescription> : null}
		</Field>
	);
};
