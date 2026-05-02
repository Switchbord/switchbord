"use client";

import type { InboundWebhookConfig, InboundWebhookRun } from "@repo/database";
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
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	CheckIcon,
	CopyIcon,
	PlusIcon,
	RefreshCwIcon,
	Trash2Icon,
	WebhookIcon,
} from "lucide-react";
import {
	useCallback,
	useEffect,
	useMemo,
	useState,
	useTransition,
} from "react";
import { formatDate } from "@/lib/format-date";

type ListResponse = {
	configs?: InboundWebhookConfig[];
	runs?: InboundWebhookRun[];
	error?: string;
};

const defaultMapping = JSON.stringify(
	{
		to: "customer.phone",
		templateName: "event.template_name",
		templateLocale: "event.locale",
		parameters: "event.parameters",
		externalId: "event.id",
	},
	null,
	2,
);

const endpointFor = (slug: string) => {
	if (typeof window === "undefined") {
		return `/api/v1/inbound-webhooks/${slug}`;
	}
	const apiOrigin =
		process.env.NEXT_PUBLIC_API_URL ??
		window.location.origin.replace(":3000", ":3002");
	return `${apiOrigin}/api/v1/inbound-webhooks/${slug}`;
};

export const InboundWebhookConfigurator = () => {
	const [configs, setConfigs] = useState<InboundWebhookConfig[]>([]);
	const [runs, setRuns] = useState<InboundWebhookRun[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [showCreateDialog, setShowCreateDialog] = useState(false);
	const [createdSecret, setCreatedSecret] = useState<string | null>(null);
	const [copiedValue, setCopiedValue] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [templateName, setTemplateName] = useState("");
	const [templateLocale, setTemplateLocale] = useState("en_US");
	const [allowedTemplates, setAllowedTemplates] = useState("");
	const [mappingText, setMappingText] = useState(defaultMapping);
	const [dryRun, setDryRun] = useState(true);
	const [isEnabled, setIsEnabled] = useState(false);
	const [, startTransition] = useTransition();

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

	const copyToClipboard = (value: string, key: string) => {
		void navigator.clipboard.writeText(value).then(() => {
			setCopiedValue(key);
			window.setTimeout(() => setCopiedValue(null), 1600);
		});
	};

	const resetCreateForm = () => {
		setName("");
		setTemplateName("");
		setTemplateLocale("en_US");
		setAllowedTemplates("");
		setMappingText(defaultMapping);
		setDryRun(true);
		setIsEnabled(false);
	};

	const closeCreateDialog = () => {
		setShowCreateDialog(false);
		setCreatedSecret(null);
		resetCreateForm();
	};

	const handleCreate = () => {
		let mapping: Record<string, string>;
		try {
			mapping = JSON.parse(mappingText) as Record<string, string>;
		} catch {
			setError("Mapping must be valid JSON.");
			return;
		}

		startTransition(() => {
			void fetch("/api/settings/inbound-webhooks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					templateName: templateName.trim() || undefined,
					templateLocale: templateLocale.trim() || undefined,
					allowedTemplateNames: allowedTemplates,
					mapping,
					dryRun,
					isEnabled,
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

	const updateConfig = (
		config: InboundWebhookConfig,
		patch: Partial<InboundWebhookConfig>,
	) => {
		startTransition(() => {
			void fetch(`/api/settings/inbound-webhooks/${config.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(patch),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						config?: InboundWebhookConfig;
						error?: string;
					};
					if (!response.ok || !body.config) {
						throw new Error(body.error ?? "update_failed");
					}
					setConfigs((current) =>
						current.map((item) =>
							item.id === config.id
								? (body.config as InboundWebhookConfig)
								: item,
						),
					);
				})
				.catch((updateError) => {
					setError(
						updateError instanceof Error
							? updateError.message
							: "Failed to update inbound webhook",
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
												<p className="font-mono text-xs text-muted-foreground break-all">
													{endpoint}
												</p>
												<p className="text-xs text-muted-foreground">
													Secret prefix {config.secretPrefix}… · Template{" "}
													{config.templateName ?? "mapped from payload"} ·
													Created {formatDate(config.createdAt)}
												</p>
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
												<Button
													onClick={() =>
														updateConfig(config, {
															isEnabled: !config.isEnabled,
														})
													}
													size="sm"
													variant="outline"
												>
													{config.isEnabled ? "Disable" : "Enable"}
												</Button>
												<Button
													onClick={() =>
														updateConfig(config, { dryRun: !config.dryRun })
													}
													size="sm"
													variant="outline"
												>
													{config.dryRun ? "Allow live queue" : "Set dry-run"}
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
									</div>
								);
							})}
						</div>
					)}
				</CardContent>
			</Card>

			<Dialog onOpenChange={closeCreateDialog} open={showCreateDialog}>
				<DialogContent>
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
									Generate a timestamped HMAC-only endpoint for transactional
									template send events. Keep dry-run enabled until testing is
									complete.
								</DialogDescription>
							</DialogHeader>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor="webhook-name">Name</FieldLabel>
									<Input
										id="webhook-name"
										onChange={(event) => setName(event.target.value)}
										placeholder="Order updates"
										value={name}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="template-name">Template name</FieldLabel>
									<Input
										id="template-name"
										onChange={(event) => setTemplateName(event.target.value)}
										placeholder="order_confirmation"
										value={templateName}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="template-locale">
										Template locale
									</FieldLabel>
									<Input
										id="template-locale"
										onChange={(event) => setTemplateLocale(event.target.value)}
										placeholder="en_US"
										value={templateLocale}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="allowed-templates">
										Allowed templates (comma separated)
									</FieldLabel>
									<Input
										id="allowed-templates"
										onChange={(event) =>
											setAllowedTemplates(event.target.value)
										}
										placeholder="order_confirmation, shipment_update"
										value={allowedTemplates}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="mapping-json">
										JSON path mapping
									</FieldLabel>
									<Textarea
										className="min-h-36 font-mono text-xs"
										id="mapping-json"
										onChange={(event) => setMappingText(event.target.value)}
										value={mappingText}
									/>
								</Field>
								<div className="grid gap-3 rounded-lg border border-border/70 p-3">
									<div className="flex items-center gap-2 text-sm">
										<Checkbox
											checked={dryRun}
											id="webhook-dry-run"
											onCheckedChange={(value) => setDryRun(Boolean(value))}
										/>
										<label htmlFor="webhook-dry-run">Dry-run only</label>
									</div>
									<div className="flex items-center gap-2 text-sm">
										<Checkbox
											checked={isEnabled}
											id="webhook-enabled"
											onCheckedChange={(value) => setIsEnabled(Boolean(value))}
										/>
										<label htmlFor="webhook-enabled">
											Enable endpoint immediately
										</label>
									</div>
								</div>
							</FieldGroup>
							<div className="mt-4 flex justify-end gap-2">
								<Button onClick={closeCreateDialog} variant="outline">
									Cancel
								</Button>
								<Button disabled={!name.trim()} onClick={handleCreate}>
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
