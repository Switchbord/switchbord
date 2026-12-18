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
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@repo/design-system/components/ui/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { REPLY_TRIAGE_TOKENS_PER_CALL } from "@/lib/reply-triage-models";
import { hasWorkspaceFeatureAccess } from "@/lib/workspace-role-access";
import { useSettingsOverview } from "./settings-context";

type TriageSettings = {
	readonly enabled: boolean;
	readonly model: string;
	readonly contextMessages: number;
	readonly lastSuccessAt: string | null;
	readonly lastError: string | null;
	readonly lastErrorAt: string | null;
};

type TriageResponse = {
	readonly available: boolean;
	readonly openRouterConfigured: boolean;
	readonly defaultModel: string;
	readonly maxContextMessages: number;
	readonly recommendedModels: ReadonlyArray<{
		readonly id: string;
		readonly note: string;
	}>;
	readonly settings: TriageSettings;
};

type CatalogModel = {
	readonly id: string;
	readonly name: string;
	readonly pricing: { readonly prompt: number; readonly completion: number };
};

/** Estimated USD per 1,000 classifications, or null when OpenRouter has no fixed price. */
export const estimateCostPerThousand = (
	pricing: CatalogModel["pricing"] | undefined,
): number | null => {
	if (!pricing || pricing.prompt < 0 || pricing.completion < 0) return null;
	return (
		(REPLY_TRIAGE_TOKENS_PER_CALL.prompt * pricing.prompt +
			REPLY_TRIAGE_TOKENS_PER_CALL.completion * pricing.completion) *
		1000
	);
};

const formatCost = (value: number | null) =>
	value === null
		? "price varies"
		: value < 0.01
			? "< $0.01 / 1,000 chats"
			: `≈ $${value.toFixed(2)} / 1,000 chats`;

const formatWhen = (iso: string | null) =>
	iso ? new Date(iso).toLocaleString() : null;

const request = async <T,>(
	url: string,
	init?: { method: string; body: unknown },
): Promise<T> => {
	const response = await fetch(url, {
		method: init?.method ?? "GET",
		headers: init ? { "Content-Type": "application/json" } : undefined,
		body: init ? JSON.stringify(init.body) : undefined,
		cache: "no-store",
	});
	const payload = (await response.json().catch(() => ({}))) as T & {
		error?: string;
	};
	if (!response.ok) {
		throw new Error(payload.error ?? `request_failed_${response.status}`);
	}
	return payload;
};

const ModelPicker = ({
	value,
	disabled,
	recommended,
	catalog,
	onChange,
}: {
	readonly value: string;
	readonly disabled: boolean;
	readonly recommended: TriageResponse["recommendedModels"];
	readonly catalog: readonly CatalogModel[];
	readonly onChange: (modelId: string) => void;
}) => {
	const [open, setOpen] = useState(false);
	const byId = useMemo(
		() => new Map(catalog.map((model) => [model.id, model] as const)),
		[catalog],
	);
	const recommendedIds = new Set(recommended.map((model) => model.id));
	const others = catalog.filter((model) => !recommendedIds.has(model.id));
	const selected = byId.get(value);

	const select = (modelId: string) => {
		setOpen(false);
		if (modelId !== value) onChange(modelId);
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="outline"
					role="combobox"
					aria-expanded={open}
					aria-label="Model"
					disabled={disabled}
					className="w-full justify-between font-normal sm:w-[420px]"
				>
					<span className="truncate">
						{selected ? `${selected.name} (${value})` : value}
					</span>
					<ChevronsUpDownIcon className="ml-2 size-4 shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-[min(92vw,520px)] p-0" align="start">
				<Command>
					<CommandInput placeholder="Search OpenRouter models…" />
					<CommandList className="max-h-80">
						<CommandEmpty>No model matches.</CommandEmpty>
						<CommandGroup heading="Recommended for this">
							{recommended.map((model) => (
								<CommandItem
									key={model.id}
									value={`${model.id} ${byId.get(model.id)?.name ?? ""}`}
									onSelect={() => select(model.id)}
									className="flex flex-col items-start gap-0.5"
								>
									<span className="flex w-full items-center gap-2">
										<CheckIcon
											className={
												model.id === value
													? "size-4 opacity-100"
													: "size-4 opacity-0"
											}
										/>
										<span className="truncate font-medium">{model.id}</span>
										<span className="ml-auto shrink-0 text-xs text-muted-foreground">
											{byId.has(model.id)
												? formatCost(
														estimateCostPerThousand(
															byId.get(model.id)?.pricing,
														),
													)
												: "not listed now"}
										</span>
									</span>
									<span className="pl-6 text-xs text-muted-foreground">
										{model.note}
									</span>
								</CommandItem>
							))}
						</CommandGroup>
						<CommandGroup heading="All OpenRouter models">
							{others.map((model) => (
								<CommandItem
									key={model.id}
									value={`${model.id} ${model.name}`}
									onSelect={() => select(model.id)}
								>
									<CheckIcon
										className={
											model.id === value
												? "size-4 opacity-100"
												: "size-4 opacity-0"
										}
									/>
									<span className="truncate">{model.id}</span>
									<span className="ml-auto shrink-0 text-xs text-muted-foreground">
										{formatCost(estimateCostPerThousand(model.pricing))}
									</span>
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
};

export const ReplyTriageSettings = () => {
	const { currentRole } = useSettingsOverview();
	const canManage = hasWorkspaceFeatureAccess(currentRole, "aiProviderConfig");
	const [data, setData] = useState<TriageResponse | null>(null);
	const [catalog, setCatalog] = useState<readonly CatalogModel[]>([]);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		void request<TriageResponse>("/api/settings/reply-triage")
			.then(setData)
			.catch(() => setError("Could not load the needs-a-reply settings."));
		void request<{ models?: CatalogModel[] }>(
			"/api/settings/llm-providers/models",
		)
			.then((payload) => setCatalog(payload.models ?? []))
			.catch(() => setCatalog([]));
	}, []);

	const save = async (patch: Partial<TriageSettings>) => {
		if (!data) return;
		const next = { ...data.settings, ...patch };
		setSaving(true);
		setError(null);
		try {
			const { settings } = await request<{ settings: TriageSettings }>(
				"/api/settings/reply-triage",
				{
					method: "PUT",
					body: {
						enabled: next.enabled,
						model: next.model,
						contextMessages: next.contextMessages,
					},
				},
			);
			setData({ ...data, settings });
		} catch (caught) {
			setError(
				caught instanceof Error &&
					caught.message === "reply_triage_migration_required"
					? "The database update for this feature is not applied yet."
					: "Could not save. Try again.",
			);
		} finally {
			setSaving(false);
		}
	};

	const settings = data?.settings;
	const controlsDisabled = !data?.available || !canManage || saving;

	return (
		<Card>
			<CardHeader>
				<div className="flex items-center justify-between gap-4">
					<div className="space-y-1.5">
						<CardTitle className="flex items-center gap-2">
							<span
								aria-hidden="true"
								className="inline-flex size-5 items-center justify-center rounded-full bg-rose-600 text-xs font-bold text-white"
							>
								!
							</span>
							Needs-a-reply triage (AI)
						</CardTitle>
						<CardDescription>
							When a customer writes, an AI model reads the chat's latest
							messages and decides whether you still owe them an answer. Chats
							that do get a red ! in the inbox. A reply from your side, or a
							closing message like "thanks", removes it.
						</CardDescription>
					</div>
					<Switch
						aria-label="Needs-a-reply triage"
						checked={settings?.enabled ?? false}
						disabled={controlsDisabled}
						onCheckedChange={(enabled) => void save({ enabled })}
					/>
				</div>
			</CardHeader>
			<CardContent className="space-y-5">
				{data && !data.available ? (
					<p className="rounded-md border border-amber-500/30 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
						Not available yet: the database update for this feature (migration
						20261218120000_inbox_reply_triage) has not been applied.
					</p>
				) : null}
				{data && !data.openRouterConfigured ? (
					<p className="rounded-md border border-amber-500/30 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
						This uses the workspace's OpenRouter key, and none is set.{" "}
						<Link
							className="font-medium underline underline-offset-2"
							href="/settings/integrations/ai/openrouter"
						>
							Add an OpenRouter key
						</Link>
						.
					</p>
				) : null}

				<div className="space-y-2">
					<p className="text-sm font-medium">Model</p>
					<ModelPicker
						value={settings?.model ?? data?.defaultModel ?? ""}
						disabled={controlsDisabled || !settings}
						recommended={data?.recommendedModels ?? []}
						catalog={catalog}
						onChange={(model) => void save({ model })}
					/>
					<p className="text-xs text-muted-foreground">
						Each classification is billed to the workspace's OpenRouter key.
						Small models answer fastest; reasoning is switched off where the
						model allows it.
					</p>
				</div>

				<div className="space-y-2">
					<p className="text-sm font-medium">Messages the model reads</p>
					<Select
						value={String(settings?.contextMessages ?? 5)}
						disabled={controlsDisabled || !settings}
						onValueChange={(value) =>
							void save({ contextMessages: Number(value) })
						}
					>
						<SelectTrigger
							className="w-40"
							aria-label="Messages the model reads"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Array.from(
								{ length: data?.maxContextMessages ?? 5 },
								(_, index) => index + 1,
							).map((count) => (
								<SelectItem key={count} value={String(count)}>
									{count === 1 ? "Latest message" : `Latest ${count} messages`}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				{settings?.lastError ? (
					<div className="space-y-1 text-sm">
						<Badge variant="destructive">Not working</Badge>
						<p className="text-muted-foreground">
							{settings.lastError}
							{settings.lastErrorAt
								? ` (${formatWhen(settings.lastErrorAt)})`
								: ""}
						</p>
					</div>
				) : settings?.enabled && settings.lastSuccessAt ? (
					<p className="text-sm text-muted-foreground">
						Last classified {formatWhen(settings.lastSuccessAt)}.
					</p>
				) : null}
				{!canManage ? (
					<p className="text-xs text-muted-foreground">
						Only workspace owners and admins can change this.
					</p>
				) : null}
				{error ? <p className="text-sm text-destructive">{error}</p> : null}
			</CardContent>
		</Card>
	);
};
