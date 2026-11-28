"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { ChannelSettingsSummary, SettingsOverview } from "@repo/domain";
import { Loader2Icon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useCallback, useState } from "react";
import type { ChannelRegistrationStatus } from "@/lib/channel-registration-view";
import {
	channelRegistrationKey,
	formatOptionalValue,
	isPlaceholder,
	maskId,
	normalizeQualityRating,
	normalizeThroughputLevel,
	qualityTone,
	rendersRegistrationPanel,
} from "@/lib/channel-settings-view";
import type { CredentialCheckState } from "@/lib/meta-credential-check";
import { ChannelRegistrationPanel } from "./channel-registration-panel";
import { ConfigField } from "./config-field";
import { ConfigToggle } from "./config-toggle";
import { MetaIdField } from "./meta-id-field";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

type ChannelInventoryRequestBody = {
	readonly channel?: ChannelSettingsSummary;
	readonly channels?: readonly ChannelSettingsSummary[];
	readonly error?: string;
};

const readChannelInventoryResponse = async (
	response: Response,
): Promise<ChannelInventoryRequestBody> => {
	const body = (await response
		.json()
		.catch(() => ({}))) as ChannelInventoryRequestBody;
	if (!response.ok) {
		throw new Error(body.error ?? "channel_inventory_request_failed");
	}
	return body;
};

const syncChannelsIntoOverview = (
	overview: SettingsOverview,
	channels: readonly ChannelSettingsSummary[],
): SettingsOverview => {
	const nextDefault = channels.find((item) => item.isDefault) ?? channels[0];
	return {
		...overview,
		channel: nextDefault ?? overview.channel,
		channels,
	};
};

const EMPTY_ADD_CHANNEL_FORM = {
	displayName: "",
	phoneNumberId: "",
	wabaId: "",
	phoneNumberE164: "",
	channelType: "production" as "test" | "production",
	isActive: true,
};

/** The inventory request in flight. Spinners are chosen from this, never from message text. */
type PendingAction =
	| { readonly kind: "refresh" | "add" }
	| {
			readonly kind: "setDefault" | "activate" | "deactivate";
			readonly channelId: string;
	  };

type InventoryMessage = {
	readonly tone: "saving" | "saved" | "error";
	readonly text: string;
};

export type LiveNumberDetails = CredentialCheckState["numbers"][number];

// ── Default number identity ───────────────────────────────────────────────

const DefaultNumberFields = ({
	saveChannelField,
}: {
	readonly saveChannelField: (
		field: string,
		value: string | boolean,
	) => Promise<SettingsOverview>;
}) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel");
	const channel = overview.channel;
	const phoneNumberIdIsReal = !isPlaceholder(channel.phoneNumberId);
	const wabaIdIsReal = !isPlaceholder(channel.wabaId);

	return (
		<div className="space-y-8">
			<div className="space-y-1">
				<h3 className="text-sm font-semibold">
					{t("sections.numbers.defaultTitle")}
				</h3>
				<p className="text-sm text-muted-foreground">
					{t("sections.numbers.defaultDescription")}
				</p>
			</div>

			<ConfigField
				id="channel-display-name"
				label={t("identity.displayName.label")}
				description={t("identity.displayName.description")}
				value={channel.displayName}
				placeholder={t("identity.displayName.placeholder")}
				onSave={(v) => saveChannelField("displayName", v)}
			/>

			<MetaIdField
				id="channel-phone-number-id"
				kind="phoneNumberId"
				label={t("identity.phoneNumberId.label")}
				description={t("identity.phoneNumberId.description")}
				value={phoneNumberIdIsReal ? channel.phoneNumberId : ""}
				maskedValue={
					phoneNumberIdIsReal ? maskId(channel.phoneNumberId) : undefined
				}
				isConfigured={phoneNumberIdIsReal}
				placeholder={t("inventory.dialog.phoneNumberIdPlaceholder")}
				externalUrl="https://business.facebook.com/wa/manage/phone-numbers/"
				findSteps={[
					t("identity.phoneNumberId.findSteps.openBusiness"),
					t("identity.phoneNumberId.findSteps.openManager"),
					t("identity.phoneNumberId.findSteps.openPhoneNumbers"),
					t("identity.phoneNumberId.findSteps.copyId"),
				]}
				onSave={(v) => saveChannelField("phoneNumberId", v)}
			/>

			<MetaIdField
				id="channel-waba-id"
				kind="wabaId"
				label={t("identity.wabaId.label")}
				description={t("identity.wabaId.description")}
				value={wabaIdIsReal ? channel.wabaId : ""}
				maskedValue={wabaIdIsReal ? maskId(channel.wabaId) : undefined}
				isConfigured={wabaIdIsReal}
				placeholder={t("inventory.dialog.wabaIdPlaceholder")}
				externalUrl="https://business.facebook.com/settings/whatsapp-business-accounts/"
				findSteps={[
					t("identity.wabaId.findSteps.openSettings"),
					t("identity.wabaId.findSteps.expandAccounts"),
					t("identity.wabaId.findSteps.selectWaba"),
				]}
				onSave={(v) => saveChannelField("wabaId", v)}
			/>

			<ConfigField
				id="channel-phone-e164"
				label={t("identity.displayPhone.label")}
				description={t("identity.displayPhone.description")}
				value={
					!isPlaceholder(channel.phoneNumberE164) ? channel.phoneNumberE164 : ""
				}
				placeholder="+1 555 123 4567"
				onSave={(v) => saveChannelField("phoneNumberE164", v)}
			/>

			<ConfigToggle
				id="channel-active"
				label={t("identity.active.label")}
				description={t("identity.active.description")}
				checked={channel.isActive}
				onSave={async (v) => {
					await saveChannelField("isActive", v);
				}}
			/>
		</div>
	);
};

// ── Live quality / throughput for one row ─────────────────────────────────

const LiveNumberFacts = ({
	qualityRating,
	throughputLevel,
}: {
	readonly qualityRating: string | null | undefined;
	readonly throughputLevel: string | null | undefined;
}) => {
	const t = useTranslations("settings.channel.inventory");
	const quality = normalizeQualityRating(qualityRating);
	const throughput = normalizeThroughputLevel(throughputLevel);
	// Unknown values are hidden: Switchbord never stored these, so an empty
	// field only ever meant "not read from Meta".
	return (
		<>
			{quality ? (
				<div className="space-y-1" data-testid="channel-quality">
					<p className="text-muted-foreground">{t("fields.quality")}</p>
					<p className={qualityTone(quality)}>{t(`quality.${quality}`)}</p>
				</div>
			) : null}
			{throughput ? (
				<div className="space-y-1" data-testid="channel-throughput">
					<p className="text-muted-foreground">{t("fields.throughput")}</p>
					<p>{t(`throughput.${throughput}`)}</p>
				</div>
			) : null}
		</>
	);
};

// ── Section ────────────────────────────────────────────────────────────────

/**
 * Step 2: the default number's ids, then every number on the workspace with
 * its Meta registration status (registration panel per Cloud API row).
 */
export const ChannelNumbersSection = ({
	step,
	channels,
	saveChannelField,
	registrationStatuses,
	onRegistrationStatus,
	liveNumbers,
}: {
	readonly step: number;
	readonly channels: readonly ChannelSettingsSummary[];
	readonly saveChannelField: (
		field: string,
		value: string | boolean,
	) => Promise<SettingsOverview>;
	readonly registrationStatuses: Readonly<
		Record<string, ChannelRegistrationStatus | null>
	>;
	readonly onRegistrationStatus: (
		key: string,
		status: ChannelRegistrationStatus | null,
	) => void;
	/** Numbers Meta reported in the live credential check (by phone id). */
	readonly liveNumbers: readonly LiveNumberDetails[];
}) => {
	const { setOverview } = useSettingsOverview();
	const tChannel = useTranslations("settings.channel");
	const t = useTranslations("settings.channel.inventory");
	const [dialogOpen, setDialogOpen] = useState(false);
	const [addForm, setAddForm] = useState(EMPTY_ADD_CHANNEL_FORM);
	const [pending, setPending] = useState<PendingAction | null>(null);
	const [message, setMessage] = useState<InventoryMessage | null>(null);

	const applyChannels = useCallback(
		(nextChannels: readonly ChannelSettingsSummary[]) => {
			setOverview((current) => syncChannelsIntoOverview(current, nextChannels));
		},
		[setOverview],
	);

	const updateAddForm = useCallback(
		(field: keyof typeof EMPTY_ADD_CHANNEL_FORM, value: string | boolean) => {
			setAddForm((current) => ({ ...current, [field]: value }));
		},
		[],
	);

	/** Runs one inventory request; every outcome is reported, none is silent. */
	const runAction = useCallback(
		async (
			action: PendingAction,
			messages: {
				readonly progress: string;
				readonly done: string;
				readonly failed: (error: string) => string;
			},
			request: () => Promise<Response>,
			onSuccess?: () => void,
		) => {
			setPending(action);
			setMessage({ tone: "saving", text: messages.progress });
			try {
				const body = await readChannelInventoryResponse(await request());
				applyChannels(body.channels ?? (body.channel ? [body.channel] : []));
				onSuccess?.();
				setMessage({ tone: "saved", text: messages.done });
			} catch (error) {
				setMessage({
					tone: "error",
					text: messages.failed(
						error instanceof Error ? error.message : "unknown",
					),
				});
			} finally {
				setPending(null);
			}
		},
		[applyChannels],
	);

	const handleRefresh = () =>
		void runAction(
			{ kind: "refresh" },
			{
				progress: t("status.refreshing"),
				done: t("status.refreshed"),
				failed: (error) => t("status.refreshFailed", { error }),
			},
			() => fetch("/api/settings/channels", { cache: "no-store" }),
		);

	const handleAddChannel = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		void runAction(
			{ kind: "add" },
			{
				progress: t("status.adding"),
				done: t("status.added"),
				failed: (error) => t("status.addFailed", { error }),
			},
			() =>
				fetch("/api/settings/channels", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(addForm),
				}),
			() => {
				setAddForm(EMPTY_ADD_CHANNEL_FORM);
				setDialogOpen(false);
			},
		);
	};

	const handleSetDefault = (channelId: string) =>
		void runAction(
			{ kind: "setDefault", channelId },
			{
				progress: t("status.updatingDefault"),
				done: t("status.defaultUpdated"),
				failed: (error) => t("status.defaultFailed", { error }),
			},
			() =>
				fetch(`/api/settings/channels/${channelId}/default`, {
					method: "POST",
				}),
		);

	const handleActivate = (channelId: string) =>
		void runAction(
			{ kind: "activate", channelId },
			{
				progress: t("status.activating"),
				done: t("status.activated"),
				failed: (error) => t("status.activateFailed", { error }),
			},
			() =>
				fetch(`/api/settings/channels/${channelId}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ isActive: true }),
				}),
		);

	const handleDeactivate = (channelId: string) =>
		void runAction(
			{ kind: "deactivate", channelId },
			{
				progress: t("status.deactivating"),
				done: t("status.deactivated"),
				failed: (error) => t("status.deactivateFailed", { error }),
			},
			() => fetch(`/api/settings/channels/${channelId}`, { method: "DELETE" }),
		);

	const busy = pending !== null;
	const isPending = (kind: PendingAction["kind"], channelId?: string) =>
		pending?.kind === kind &&
		(channelId === undefined ||
			("channelId" in pending && pending.channelId === channelId));
	const activeCount = channels.filter((item) => item.isActive).length;
	const liveById = new Map(liveNumbers.map((item) => [item.id, item]));

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.numbers}
			step={step}
			title={tChannel("sections.numbers.title")}
			description={tChannel("sections.numbers.description")}
		>
			<DefaultNumberFields saveChannelField={saveChannelField} />

			<div className="space-y-4 border-t border-border/70 pt-6">
				<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
					<div className="space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<h3 className="text-sm font-semibold">{t("title")}</h3>
							<Badge variant="outline" className="text-muted-foreground">
								{t("activeCount", {
									active: activeCount,
									total: channels.length,
								})}
							</Badge>
						</div>
						<p className="text-sm text-muted-foreground">{t("description")}</p>
					</div>
					<div className="flex flex-col gap-2 sm:flex-row">
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={handleRefresh}
							disabled={busy}
							className="w-full sm:w-auto"
						>
							{isPending("refresh") ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : (
								<RefreshCwIcon className="size-3.5" />
							)}
							{t("actions.refresh")}
						</Button>
						<Button
							type="button"
							size="sm"
							onClick={() => setDialogOpen(true)}
							disabled={busy}
							className="w-full sm:w-auto"
						>
							<PlusIcon className="size-3.5" />
							{t("actions.addPhoneNumber")}
						</Button>
					</div>
				</div>

				<div className="space-y-3">
					{channels.length === 0 ? (
						<div className="rounded-lg border border-dashed border-border/70 p-6 text-sm text-muted-foreground">
							{t("empty")}
						</div>
					) : (
						channels.map((item) => {
							const registrationKey = channelRegistrationKey(item);
							const live = liveById.get(item.phoneNumberId);
							// Live from Meta: the row's registration read first (its own
							// WABA token), else the credential check's number list.
							const registeredQuality =
								registrationStatuses[registrationKey]?.meta.qualityRating;
							return (
								<div
									key={item.id}
									className="rounded-lg border border-border/70 p-4 space-y-4"
									data-testid="channel-inventory-row"
								>
									<div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
										<div className="min-w-0 space-y-2">
											<div className="flex flex-wrap items-center gap-2">
												<h4 className="text-sm font-semibold break-words">
													{item.displayName || t("unnamed")}
												</h4>
												{item.isDefault ? (
													<Badge
														variant="outline"
														className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
													>
														{t("badges.default")}
													</Badge>
												) : null}
												<Badge
													variant="outline"
													className={
														item.isActive
															? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
															: "text-muted-foreground"
													}
												>
													{item.isActive
														? t("badges.active")
														: t("badges.inactive")}
												</Badge>
												<Badge
													variant="outline"
													className="text-muted-foreground"
												>
													{item.channelType === "test"
														? t("badges.test")
														: t("badges.production")}
												</Badge>
											</div>
											<div className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-3">
												<div className="space-y-1">
													<p className="text-muted-foreground">
														{t("fields.displayPhone")}
													</p>
													<p className="font-medium break-all">
														{formatOptionalValue(
															item.phoneNumberE164,
															t("notSet"),
														)}
													</p>
												</div>
												<div className="space-y-1">
													<p className="text-muted-foreground">
														{t("fields.phoneNumberId")}
													</p>
													<code className="font-mono break-all">
														{formatOptionalValue(
															item.phoneNumberId,
															t("notSet"),
														)}
													</code>
												</div>
												<div className="space-y-1">
													<p className="text-muted-foreground">
														{t("fields.wabaId")}
													</p>
													<code className="font-mono break-all">
														{formatOptionalValue(item.wabaId, t("notSet"))}
													</code>
												</div>
												<LiveNumberFacts
													qualityRating={
														typeof registeredQuality === "string" &&
														normalizeQualityRating(registeredQuality)
															? registeredQuality
															: live?.qualityRating
													}
													throughputLevel={live?.throughputLevel}
												/>
											</div>
										</div>

										<div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy || item.isDefault || !item.isActive}
												onClick={() => handleSetDefault(item.id)}
												className="w-full sm:w-auto"
											>
												{isPending("setDefault", item.id) ? (
													<Loader2Icon className="size-3.5 animate-spin" />
												) : null}
												{t("actions.setDefault")}
											</Button>
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy || item.isDefault}
												onClick={() =>
													item.isActive
														? handleDeactivate(item.id)
														: handleActivate(item.id)
												}
												className="w-full sm:w-auto"
											>
												{isPending("activate", item.id) ||
												isPending("deactivate", item.id) ? (
													<Loader2Icon className="size-3.5 animate-spin" />
												) : null}
												{item.isActive
													? t("actions.deactivate")
													: t("actions.activate")}
											</Button>
										</div>
									</div>
									{/* BORD-1133: Meta registration status + actions for Cloud API numbers */}
									{rendersRegistrationPanel(item) ? (
										<div className="border-t border-border/70 pt-4">
											<ChannelRegistrationPanel
												key={registrationKey}
												channelId={item.id}
												onStatusChange={(status) =>
													onRegistrationStatus(registrationKey, status)
												}
											/>
										</div>
									) : null}
								</div>
							);
						})
					)}
				</div>

				{message ? (
					<p
						className={`text-xs ${
							message.tone === "error"
								? "text-destructive"
								: message.tone === "saved"
									? "text-emerald-600 dark:text-emerald-400"
									: "text-muted-foreground"
						}`}
						role={message.tone === "error" ? "alert" : "status"}
					>
						{message.text}
					</p>
				) : null}
			</div>

			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="sm:max-w-lg">
					<form onSubmit={handleAddChannel} className="space-y-5">
						<DialogHeader>
							<DialogTitle>{t("dialog.title")}</DialogTitle>
							<DialogDescription>{t("dialog.description")}</DialogDescription>
						</DialogHeader>

						<div className="grid gap-4">
							<div className="space-y-2">
								<Label htmlFor="add-channel-display-name">
									{t("dialog.displayName")}
								</Label>
								<Input
									id="add-channel-display-name"
									value={addForm.displayName}
									onChange={(event) =>
										updateAddForm("displayName", event.target.value)
									}
									placeholder={t("dialog.displayNamePlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-phone-e164">
									{t("dialog.displayPhone")}
								</Label>
								<Input
									id="add-channel-phone-e164"
									value={addForm.phoneNumberE164}
									onChange={(event) =>
										updateAddForm("phoneNumberE164", event.target.value)
									}
									placeholder="+15551234567"
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-phone-id">
									{t("dialog.phoneNumberId")}
								</Label>
								<Input
									id="add-channel-phone-id"
									value={addForm.phoneNumberId}
									onChange={(event) =>
										updateAddForm("phoneNumberId", event.target.value)
									}
									placeholder={t("dialog.phoneNumberIdPlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-waba-id">
									{t("dialog.wabaId")}
								</Label>
								<Input
									id="add-channel-waba-id"
									value={addForm.wabaId}
									onChange={(event) =>
										updateAddForm("wabaId", event.target.value)
									}
									placeholder={t("dialog.wabaIdPlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-type">
									{t("dialog.channelType")}
								</Label>
								<Select
									value={addForm.channelType}
									onValueChange={(value) =>
										updateAddForm("channelType", value as "test" | "production")
									}
								>
									<SelectTrigger id="add-channel-type">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="production">
											{t("badges.production")}
										</SelectItem>
										<SelectItem value="test">{t("badges.test")}</SelectItem>
									</SelectContent>
								</Select>
							</div>
							<div className="flex items-center justify-between rounded-lg border border-border/70 p-3">
								<div className="space-y-1">
									<Label htmlFor="add-channel-active">
										{t("badges.active")}
									</Label>
									<p className="text-xs text-muted-foreground">
										{t("dialog.activeDescription")}
									</p>
								</div>
								<Switch
									id="add-channel-active"
									checked={addForm.isActive}
									onCheckedChange={(value) => updateAddForm("isActive", value)}
								/>
							</div>
						</div>

						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								onClick={() => setDialogOpen(false)}
							>
								{t("actions.cancel")}
							</Button>
							<Button type="submit" disabled={busy}>
								{isPending("add") ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : null}
								{t("actions.addPhoneNumber")}
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</SettingsChannelSectionCard>
	);
};
