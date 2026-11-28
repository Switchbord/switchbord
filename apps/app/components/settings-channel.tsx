"use client";

import type { SettingsOverview } from "@repo/domain";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import {
	type ChannelRegistrationStatus,
	deriveRegistrationBadge,
	isRegistrableChannel,
} from "@/lib/channel-registration-view";
import {
	channelRegistrationKey,
	isConfiguredMetaId,
	rendersRegistrationPanel,
} from "@/lib/channel-settings-view";
import type { WebhookSubscriptionState } from "@/lib/meta-webhook-subscription";
import {
	type ConnectionInputs,
	deriveConnectionStatus,
} from "@/lib/whatsapp-connection-status";
import {
	AutoReplySection,
	type ChannelFieldUpdate,
} from "./settings-channel-auto-reply";
import { ChannelSetupChecklist } from "./settings-channel-checklist";
import {
	credentialCheckState,
	useCredentialCheck,
} from "./settings-channel-credential-check";
import { ChannelCredentialsSection } from "./settings-channel-credentials";
import { ChannelGrowthSection } from "./settings-channel-growth";
import {
	ChannelMarketingSection,
	type MetaAdsInitialState,
} from "./settings-channel-marketing";
import { ChannelNumbersSection } from "./settings-channel-numbers";
import { ChannelConnectionStatus } from "./settings-channel-status";
import { ChannelWebhookSection } from "./settings-channel-webhook";
import { useSettingsOverview } from "./settings-context";

// WhatsApp channel settings, in setup order:
//   status summary (what "Connected" measures, with links to each fix)
//   1 Credentials  2 Numbers & registration  3 Webhook & subscription
//   4 Auto-reply   5 Marketing               6 Growth tools   7 Checklist
// Each section is its own component (settings-channel-*.tsx); this file only
// owns the state the sections share.

const postChannelFields = async (body: object): Promise<SettingsOverview> => {
	const response = await fetch("/api/settings/channel-field", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const result = (await response.json().catch(() => ({}))) as {
		error?: string;
		overview?: SettingsOverview;
	};
	if (!response.ok || !result.overview) {
		throw new Error(result.error ?? "save_failed");
	}
	return result.overview;
};

type WebhookRead = {
	/** The channel + phone + WABA ids the read was made for. */
	readonly identityKey: string;
	readonly state: WebhookSubscriptionState | null;
};

export const SettingsChannelSection = ({
	metaAds,
}: {
	/** Saved Meta Ads credential state, read on the server. */
	readonly metaAds?: MetaAdsInitialState;
} = {}) => {
	const { overview, setOverview } = useSettingsOverview();
	const t = useTranslations("settings.channel");

	const applyOverview = useCallback(
		(nextOverview: SettingsOverview) => {
			setOverview((current) =>
				current.workspace.id === nextOverview.workspace.id
					? nextOverview
					: current,
			);
		},
		[setOverview],
	);

	// ── Channel field writes ───────────────────────────────────────────

	const saveChannelField = useCallback(
		async (field: string, value: string | boolean) => {
			const next = await postChannelFields({ field, value });
			applyOverview(next);
			return next;
		},
		[applyOverview],
	);

	/** Several fields, validated and written together (all or nothing). */
	const saveChannelFields = useCallback(
		async (updates: readonly ChannelFieldUpdate[]) => {
			const next = await postChannelFields({ updates });
			applyOverview(next);
			return next;
		},
		[applyOverview],
	);

	const channel = overview.channel;
	const channels =
		overview.channels && overview.channels.length > 0
			? overview.channels
			: [overview.channel];

	// ── Meta registration, reported by the inventory rows (BORD-1133) ───

	const [registrationStatuses, setRegistrationStatuses] = useState<
		Readonly<Record<string, ChannelRegistrationStatus | null>>
	>({});
	const handleRegistrationStatus = useCallback(
		(key: string, status: ChannelRegistrationStatus | null) => {
			setRegistrationStatuses((current) =>
				current[key] === status ? current : { ...current, [key]: status },
			);
		},
		[],
	);

	// Every live check below is keyed on the channel AND its phone and WABA
	// ids: changing an id starts new reads instead of keeping old results.
	const identityKey = channelRegistrationKey(channel);

	// ── Live credential check of the default channel ─────────────────────

	const wabaIsReal = isConfiguredMetaId(channel.wabaId);
	const credentialChannelId =
		channel.provider === "meta_whatsapp_cloud" && channel.id
			? channel.id
			: null;
	// Automatic once a WABA is saved; before that it runs on request only.
	const autoCredentialCheck = Boolean(credentialChannelId) && wabaIsReal;
	const credentialCheck = useCredentialCheck(
		credentialChannelId,
		autoCredentialCheck,
		identityKey,
	);
	const runCredentialCheck = credentialCheck.run;
	const handleAccessTokenSaved = useCallback(() => {
		if (autoCredentialCheck) void runCredentialCheck();
	}, [autoCredentialCheck, runCredentialCheck]);

	// ── Webhook delivery, reported by the webhook panel ──────────────────

	const [webhookRead, setWebhookRead] = useState<WebhookRead | null>(null);
	const handleWebhookState = useCallback(
		(state: WebhookSubscriptionState | null) =>
			setWebhookRead({ identityKey, state }),
		[identityKey],
	);

	// ── What "Connected" measures ─────────────────────────────────────────

	const checkedState = credentialCheckState(credentialCheck.result);
	const credentialError =
		credentialCheck.result.kind === "error"
			? credentialCheck.result.code
			: null;
	const connectionInputs: ConnectionInputs = {
		idsConfigured:
			isConfiguredMetaId(channel.phoneNumberId) &&
			isConfiguredMetaId(channel.wabaId),
		credentials: checkedState
			? {
					tokenValid: checkedState.tokenValid,
					wabaVisible: checkedState.wabaVisible,
				}
			: credentialError === "missing_access_token"
				? // No token saved is a definite failure of the token check.
					{ tokenValid: false, wabaVisible: null }
				: credentialError
					? null
					: undefined,
		registration: !isRegistrableChannel(channel)
			? "not_applicable"
			: identityKey in registrationStatuses
				? deriveRegistrationBadge(registrationStatuses[identityKey])
				: // Only a row that renders a registration panel ever reports.
					rendersRegistrationPanel(channel) &&
						channels.some(
							(item) => channelRegistrationKey(item) === identityKey,
						)
					? undefined
					: "unavailable",
		webhook:
			webhookRead && webhookRead.identityKey === identityKey
				? webhookRead.state
					? {
							subscribed: webhookRead.state.subscribed,
							callbackMatches: webhookRead.state.callbackMatches,
						}
					: null
				: undefined,
	};
	const connection = deriveConnectionStatus(connectionInputs);

	return (
		<div className="flex flex-col gap-8 w-full min-w-0 overflow-hidden">
			<div className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">
					{t("header.title")}
				</h1>
				<p className="text-sm text-muted-foreground">
					{t("header.description")}
				</p>
				<Link
					className="inline-flex items-center gap-1.5 pt-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
					href={"/settings/getting-started" as Route}
				>
					<span
						aria-hidden="true"
						className="text-emerald-600 dark:text-emerald-400"
					>
						↗
					</span>
					{t("header.gettingStarted")}
				</Link>
			</div>

			<ChannelConnectionStatus
				status={connection.status}
				checks={connection.checks}
			/>

			<ChannelCredentialsSection
				step={1}
				credentialCheck={credentialCheck.result}
				canRunCredentialCheck={Boolean(credentialChannelId)}
				onRunCredentialCheck={() => void runCredentialCheck()}
				onAccessTokenSaved={handleAccessTokenSaved}
			/>

			<ChannelNumbersSection
				step={2}
				channels={channels}
				saveChannelField={saveChannelField}
				registrationStatuses={registrationStatuses}
				onRegistrationStatus={handleRegistrationStatus}
				liveNumbers={checkedState?.numbers ?? []}
			/>

			<ChannelWebhookSection step={3} onWebhookState={handleWebhookState} />

			<AutoReplySection
				key={channel.id}
				step={4}
				saveChannelFields={saveChannelFields}
			/>

			<ChannelMarketingSection step={5} metaAds={metaAds} />

			<ChannelGrowthSection step={6} />

			<ChannelSetupChecklist step={7} />
		</div>
	);
};
