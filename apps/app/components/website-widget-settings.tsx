"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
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
	FieldError,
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
import { Switch } from "@repo/design-system/components/ui/switch";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { ChannelSettingsSummary, SettingsOverview } from "@repo/domain";
import {
	CheckCircle2Icon,
	ClipboardIcon,
	Code2Icon,
	CopyIcon,
	ExternalLinkIcon,
	Globe2Icon,
	InfoIcon,
	Loader2Icon,
	PlusIcon,
	Settings2Icon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { useSettingsOverview } from "./settings-context";

type WidgetAiMode = "off" | "draft" | "auto_send";

type WidgetForm = {
	displayName: string;
	slug: string;
	isEnabled: boolean;
	allowedOriginsText: string;
	title: string;
	welcomeMessage: string;
	aiMode: WidgetAiMode;
	accentColor: string;
	position: "left" | "right";
};

type SaveState = "idle" | "saving" | "saved" | "error";

const DEFAULT_FORM: WidgetForm = {
	displayName: "Website support",
	slug: "website-support",
	isEnabled: true,
	allowedOriginsText: "",
	title: "Website support",
	welcomeMessage: "Hi — how can we help?",
	aiMode: "off",
	accentColor: "#059669",
	position: "right",
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const getStringSetting = (
	value: Record<string, unknown> | undefined,
	key: string,
	fallback: string,
) => (typeof value?.[key] === "string" ? (value[key] as string) : fallback);

const AI_MODES: readonly WidgetAiMode[] = ["off", "draft", "auto_send"];

const getAiModeSetting = (
	value: Record<string, unknown> | undefined,
): WidgetAiMode =>
	AI_MODES.includes(value?.aiMode as WidgetAiMode)
		? (value?.aiMode as WidgetAiMode)
		: "off";

const normalizeSlugPreview = (value: string) =>
	value
		.trim()
		.toLowerCase()
		.replace(/[_\s]+/g, "-")
		.replace(/[^a-z0-9-]/g, "")
		.replace(/-+/g, "-");

const linesToOrigins = (value: string) =>
	value
		.split(/\n|,/)
		.map((line) => line.trim())
		.filter(Boolean);

const formFromWidget = (widget: ChannelSettingsSummary): WidgetForm => {
	const config = widget.websiteWidget;
	const settings = asRecord(config?.settings);
	const theme = asRecord(config?.theme);
	return {
		displayName: widget.displayName,
		slug: config?.slug ?? "",
		isEnabled: config?.isEnabled ?? true,
		allowedOriginsText: (config?.allowedOrigins ?? []).join("\n"),
		title: getStringSetting(settings, "title", widget.displayName),
		welcomeMessage: getStringSetting(
			settings,
			"welcomeMessage",
			"Hi — how can we help?",
		),
		aiMode: getAiModeSetting(settings),
		accentColor: getStringSetting(
			theme,
			"accentColor",
			getStringSetting(theme, "accent", "#059669"),
		),
		position:
			theme.position === "left" || theme.position === "right"
				? theme.position
				: "right",
	};
};

const isWidget = (channel: ChannelSettingsSummary) =>
	channel.provider === "website_widget" && Boolean(channel.websiteWidget);

const getApiBase = (overview: SettingsOverview) => {
	const endpoint = overview.developer.endpoints.find(
		(item) => item.kind === "api" || item.id === "api",
	);
	return (
		endpoint?.url ??
		process.env.NEXT_PUBLIC_API_URL ??
		"http://localhost:3002"
	).replace(/\/$/, "");
};

const buildSnippet = (apiBase: string, slug: string) =>
	`<script async src="${apiBase}/widgets/${encodeURIComponent(slug)}/embed.js"></script>`;

const hasOrigin = (value: string) => linesToOrigins(value).length > 0;

export const WebsiteWidgetSettingsSection = ({
	initialWidgets,
}: {
	readonly initialWidgets: readonly ChannelSettingsSummary[];
}) => {
	const t = useTranslations("settings.websiteWidget");
	const { overview } = useSettingsOverview();
	const [widgets, setWidgets] = useState(initialWidgets.filter(isWidget));
	const [selectedId, setSelectedId] = useState<string | null>(
		widgets[0]?.id ?? null,
	);
	const selectedWidget = selectedId
		? (widgets.find((widget) => widget.id === selectedId) ?? null)
		: null;
	const [form, setForm] = useState<WidgetForm>(() =>
		selectedWidget ? formFromWidget(selectedWidget) : DEFAULT_FORM,
	);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState<string | null>(null);
	const [isPending, startTransition] = useTransition();
	const apiBase = useMemo(() => getApiBase(overview), [overview]);
	const normalizedSlug = normalizeSlugPreview(form.slug);
	const snippet = buildSnippet(apiBase, normalizedSlug || "your-widget-slug");
	const directChatUrl = `${apiBase}/chat/${encodeURIComponent(normalizedSlug || "your-widget-slug")}`;
	const configUrl = `${apiBase}/api/v1/widgets/${encodeURIComponent(normalizedSlug || "your-widget-slug")}/config`;
	const installChecks = [
		{
			id: "enabled",
			label: t("diagnostics.enabled"),
			ok: form.isEnabled,
			detail: form.isEnabled
				? t("diagnostics.enabledOk")
				: t("diagnostics.enabledWarn"),
		},
		{
			id: "origins",
			label: t("diagnostics.origins"),
			ok: hasOrigin(form.allowedOriginsText),
			detail: hasOrigin(form.allowedOriginsText)
				? t("diagnostics.originsOk")
				: t("diagnostics.originsWarn"),
		},
		{
			id: "slug",
			label: t("diagnostics.slug"),
			ok: normalizedSlug.length >= 3,
			detail:
				normalizedSlug.length >= 3
					? t("diagnostics.slugOk")
					: t("diagnostics.slugWarn"),
		},
		{
			id: "snippet",
			label: t("diagnostics.snippet"),
			ok: Boolean(selectedWidget),
			detail: selectedWidget
				? t("diagnostics.snippetOk")
				: t("diagnostics.snippetWarn"),
		},
	];

	const selectWidget = (widget: ChannelSettingsSummary) => {
		setSelectedId(widget.id);
		setForm(formFromWidget(widget));
		setError(null);
		setSaveState("idle");
	};

	const updateForm = <Key extends keyof WidgetForm>(
		key: Key,
		value: WidgetForm[Key],
	) => {
		setForm((current) => ({ ...current, [key]: value }));
		setSaveState("idle");
		setError(null);
	};

	const copy = async (key: string, value: string) => {
		await navigator.clipboard.writeText(value);
		setCopied(key);
		window.setTimeout(() => setCopied(null), 1500);
	};

	const persist = async () => {
		setSaveState("saving");
		setError(null);
		const body = {
			displayName: form.displayName,
			slug: form.slug,
			isEnabled: form.isEnabled,
			allowedOrigins: linesToOrigins(form.allowedOriginsText),
			settings: {
				title: form.title,
				welcomeMessage: form.welcomeMessage,
				aiMode: form.aiMode,
			},
			theme: {
				accent: form.accentColor,
				accentColor: form.accentColor,
				position: form.position,
			},
		};
		const url = selectedWidget
			? `/api/settings/website-widgets/${selectedWidget.id}`
			: "/api/settings/website-widgets";
		const response = await fetch(url, {
			method: selectedWidget ? "PATCH" : "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const payload = await response.json().catch(() => ({}));
		if (!response.ok) {
			const code =
				typeof payload.error === "string" ? payload.error : "fallback";
			setError(
				t.has(`errors.${code}`) ? t(`errors.${code}`) : t("errors.fallback"),
			);
			setSaveState("error");
			return;
		}
		const nextWidgets = Array.isArray(payload.widgets)
			? (payload.widgets as ChannelSettingsSummary[]).filter(isWidget)
			: widgets;
		const nextWidget = payload.widget as ChannelSettingsSummary | undefined;
		setWidgets(nextWidgets);
		if (nextWidget?.id) setSelectedId(nextWidget.id);
		setForm(nextWidget ? formFromWidget(nextWidget) : form);
		setSaveState("saved");
	};

	const startCreate = () => {
		setSelectedId(null);
		setForm(DEFAULT_FORM);
		setError(null);
		setSaveState("idle");
	};

	return (
		<div className="mx-auto flex w-full max-w-6xl flex-col gap-8">
			<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-2">
					<Badge
						variant="secondary"
						className="w-fit border border-emerald-500/20 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
					>
						{t("header.badge")}
					</Badge>
					<div>
						<h2 className="text-lg font-semibold tracking-tight">
							{t("header.title")}
						</h2>
						<p className="max-w-2xl text-sm text-muted-foreground">
							{t("header.description")}
						</p>
					</div>
				</div>
				<Button className="gap-2" onClick={startCreate} type="button">
					<PlusIcon className="size-4" />
					{t("actions.newWidget")}
				</Button>
			</div>

			<div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base font-semibold tracking-tight">
							{t("inventory.title")}
						</CardTitle>
						<CardDescription>{t("inventory.description")}</CardDescription>
					</CardHeader>
					<CardContent className="space-y-2">
						{widgets.length === 0 ? (
							<div className="rounded-xl border border-dashed border-border/70 p-4 text-sm text-muted-foreground">
								{t("inventory.empty")}
							</div>
						) : (
							widgets.map((widget) => (
								<button
									className={`w-full rounded-xl border p-3 text-left transition-colors ${widget.id === selectedWidget?.id ? "border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-500/10" : "border-border/70 hover:bg-muted/60"}`}
									key={widget.id}
									onClick={() => selectWidget(widget)}
									type="button"
								>
									<div className="flex items-center justify-between gap-3">
										<span className="font-medium text-sm">
											{widget.displayName}
										</span>
										<span
											className={`size-2 rounded-full ${widget.websiteWidget?.isEnabled ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
										/>
									</div>
									<p className="mt-1 break-all font-mono text-muted-foreground text-xs">
										/{widget.websiteWidget?.slug}
									</p>
								</button>
							))
						)}
					</CardContent>
				</Card>

				<div className="space-y-6">
					<Card className="border-border/70">
						<CardHeader>
							<CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
								<Settings2Icon className="size-4 text-emerald-700 dark:text-emerald-300" />
								{selectedWidget
									? t("editor.titleEdit")
									: t("editor.titleCreate")}
							</CardTitle>
							<CardDescription>{t("editor.description")}</CardDescription>
						</CardHeader>
						<CardContent>
							<FieldGroup>
								<div className="grid gap-4 sm:grid-cols-2">
									<Field>
										<FieldLabel htmlFor="widget-display-name">
											{t("fields.displayName.label")}
										</FieldLabel>
										<Input
											id="widget-display-name"
											value={form.displayName}
											onChange={(event) =>
												updateForm("displayName", event.target.value)
											}
										/>
										<FieldDescription>
											{t("fields.displayName.description")}
										</FieldDescription>
									</Field>
									<Field>
										<FieldLabel htmlFor="widget-slug">
											{t("fields.slug.label")}
										</FieldLabel>
										<Input
											id="widget-slug"
											value={form.slug}
											onChange={(event) =>
												updateForm("slug", event.target.value)
											}
										/>
										<FieldDescription>
											{t("fields.slug.description")}
										</FieldDescription>
									</Field>
								</div>

								<Field
									orientation="horizontal"
									className="rounded-xl border border-border/70 p-4"
								>
									<div className="flex-1 space-y-1">
										<FieldLabel htmlFor="widget-enabled">
											{t("fields.enabled.label")}
										</FieldLabel>
										<FieldDescription>
											{t("fields.enabled.description")}
										</FieldDescription>
									</div>
									<Switch
										id="widget-enabled"
										checked={form.isEnabled}
										onCheckedChange={(checked) =>
											updateForm("isEnabled", checked)
										}
									/>
								</Field>

								<Field>
									<FieldLabel htmlFor="widget-origins">
										{t("fields.allowedOrigins.label")}
									</FieldLabel>
									<Textarea
										id="widget-origins"
										name="widget-origins"
										value={form.allowedOriginsText}
										rows={4}
										placeholder="https://example.com"
										onChange={(event) =>
											updateForm("allowedOriginsText", event.target.value)
										}
									/>
									<FieldDescription>
										{t("fields.allowedOrigins.description")}
									</FieldDescription>
								</Field>

								<div className="grid gap-4 sm:grid-cols-2">
									<Field>
										<FieldLabel htmlFor="widget-title">
											{t("fields.title.label")}
										</FieldLabel>
										<Input
											id="widget-title"
											value={form.title}
											onChange={(event) =>
												updateForm("title", event.target.value)
											}
										/>
									</Field>
									<Field>
										<FieldLabel htmlFor="widget-accent">
											{t("fields.accentColor.label")}
										</FieldLabel>
										<Input
											id="widget-accent"
											value={form.accentColor}
											onChange={(event) =>
												updateForm("accentColor", event.target.value)
											}
										/>
									</Field>
								</div>

								<Field>
									<FieldLabel htmlFor="widget-welcome">
										{t("fields.welcomeMessage.label")}
									</FieldLabel>
									<Textarea
										id="widget-welcome"
										name="widget-welcome"
										rows={3}
										value={form.welcomeMessage}
										onChange={(event) =>
											updateForm("welcomeMessage", event.target.value)
										}
									/>
								</Field>

								<Field className="rounded-xl border border-border/70 p-4">
									<div className="space-y-1">
										<FieldLabel htmlFor="widget-ai-mode">
											{t("ai.label")}
										</FieldLabel>
										<FieldDescription>{t("ai.description")}</FieldDescription>
									</div>
									<Select
										onValueChange={(value) =>
											updateForm("aiMode", value as WidgetAiMode)
										}
										value={form.aiMode}
									>
										<SelectTrigger className="w-full" id="widget-ai-mode">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												<SelectItem value="off">{t("ai.modes.off")}</SelectItem>
												<SelectItem value="draft">
													{t("ai.modes.draft")}
												</SelectItem>
												<SelectItem value="auto_send">
													{t("ai.modes.autoSend")}
												</SelectItem>
											</SelectGroup>
										</SelectContent>
									</Select>
									<FieldDescription>{t("ai.helper")}</FieldDescription>
								</Field>

								{error ? <FieldError>{error}</FieldError> : null}
								<div className="flex items-center justify-end gap-3">
									{saveState === "saved" ? (
										<span className="text-emerald-600 text-sm">
											{t("actions.saved")}
										</span>
									) : null}
									<Button
										disabled={isPending || saveState === "saving"}
										onClick={() => startTransition(() => void persist())}
										type="button"
									>
										{isPending || saveState === "saving" ? (
											<Loader2Icon className="size-4 animate-spin" />
										) : null}
										{selectedWidget ? t("actions.save") : t("actions.create")}
									</Button>
								</div>
							</FieldGroup>
						</CardContent>
					</Card>

					<div className="grid gap-6 xl:grid-cols-2">
						<Card className="border-border/70">
							<CardHeader>
								<CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
									<Code2Icon className="size-4 text-emerald-700 dark:text-emerald-300" />
									{t("embed.title")}
								</CardTitle>
								<CardDescription>{t("embed.description")}</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								<div className="rounded-xl border border-border/70 bg-muted/50 p-3">
									<code className="block whitespace-pre-wrap break-all font-mono text-xs">
										{snippet}
									</code>
								</div>
								<div className="flex flex-wrap gap-2">
									<Button
										className="gap-2"
										onClick={() => void copy("snippet", snippet)}
										size="sm"
										type="button"
										variant="outline"
									>
										{copied === "snippet" ? (
											<ClipboardIcon className="size-4" />
										) : (
											<CopyIcon className="size-4" />
										)}
										{copied === "snippet"
											? t("actions.copied")
											: t("actions.copySnippet")}
									</Button>
									<Button asChild className="gap-2" size="sm" variant="outline">
										<a href={directChatUrl} rel="noreferrer" target="_blank">
											<ExternalLinkIcon className="size-4" />
											{t("actions.openDirectChat")}
										</a>
									</Button>
								</div>
								<div className="space-y-2 rounded-xl border border-border/70 p-3 text-sm">
									<div className="flex items-center gap-2 text-muted-foreground">
										<Globe2Icon className="size-4" />
										{t("embed.urls")}
									</div>
									<p className="break-all font-mono text-xs">{directChatUrl}</p>
									<p className="break-all font-mono text-xs">{configUrl}</p>
								</div>
							</CardContent>
						</Card>

						<Card className="border-border/70">
							<CardHeader>
								<CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
									<InfoIcon className="size-4 text-emerald-700 dark:text-emerald-300" />
									{t("diagnostics.title")}
								</CardTitle>
								<CardDescription>
									{t("diagnostics.description")}
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-3">
								{installChecks.map((check) => (
									<div
										className="flex gap-3 rounded-xl border border-border/70 p-3"
										key={check.id}
									>
										{check.ok ? (
											<CheckCircle2Icon className="mt-0.5 size-4 text-emerald-600" />
										) : (
											<TriangleAlertIcon className="mt-0.5 size-4 text-amber-600" />
										)}
										<div className="space-y-1">
											<p className="font-medium text-sm">{check.label}</p>
											<p className="text-muted-foreground text-xs">
												{check.detail}
											</p>
										</div>
									</div>
								))}
							</CardContent>
						</Card>
					</div>

					<Alert>
						<InfoIcon className="size-4" />
						<AlertTitle>{t("security.title")}</AlertTitle>
						<AlertDescription>{t("security.description")}</AlertDescription>
					</Alert>
				</div>
			</div>
		</div>
	);
};
