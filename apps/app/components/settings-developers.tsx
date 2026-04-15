"use client";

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
import type { IntegrationInstall, SettingsOverview } from "@repo/domain";
import {
	CheckCircle2Icon,
	CopyIcon,
	KeyRoundIcon,
	PlugZapIcon,
	RouteIcon,
	TriangleAlertIcon,
} from "lucide-react";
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

export const SettingsDevelopersSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const [integrationsForm, setIntegrationsForm] = useState(
		overview.developer.integrations,
	);
	const [copiedEndpointId, setCopiedEndpointId] = useState<string | null>(null);
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [, startTransition] = useTransition();

	const copyToClipboard = async (id: string, value: string) => {
		await navigator.clipboard.writeText(value);
		setCopiedEndpointId(id);
		window.setTimeout(() => setCopiedEndpointId(null), 1500);
	};

	const handleIntegrationsSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		startTransition(() => {
			void fetch("/api/settings/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ integrations: integrationsForm }),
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
					setIntegrationsForm(body.overview.developer.integrations);
					setSaveStatus({
						kind: "saved",
						message: "Integration inventory updated.",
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
											<span className="font-medium">{endpoint.label}</span>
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
							token) are workspace-managed through the Provider tab. Platform
							bootstrap credentials use environment variables.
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
												credential.configured ? "secondary" : "destructive"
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
						Track connector readiness for provider, CRM, marketing, and support
						surfaces. This persists at the workspace level.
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
												<span className="font-medium">{integration.name}</span>
												<Badge variant="outline">{integration.category}</Badge>
											</div>
											<p className="text-sm text-muted-foreground">
												{integration.notes || "No connector notes yet."}
											</p>
										</div>
										<Badge
											variant={integrationStatusVariant(integration.status)}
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
															<SelectItem value="planned">Planned</SelectItem>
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
														Disable connectors that should stay visible but out
														of runtime use.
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
								<SaveStatus status={saveStatus} />
								<Button type="submit">Save integrations</Button>
							</div>
						</div>
					</form>
				</div>
			</section>
		</div>
	);
};
