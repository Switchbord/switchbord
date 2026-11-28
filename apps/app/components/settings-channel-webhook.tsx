"use client";

import { useTranslations } from "next-intl";
import {
	channelRegistrationKey,
	isConfiguredMetaId,
} from "@/lib/channel-settings-view";
import type { WebhookSubscriptionState } from "@/lib/meta-webhook-subscription";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";
import { WebhookDeliveryPanel } from "./webhook-delivery-panel";

/**
 * Step 3: Switchbord's callback URL and Meta's side of delivery (WABA
 * subscribed to the token's app, callback in effect), with Subscribe.
 */
export const ChannelWebhookSection = ({
	step,
	onWebhookState,
}: {
	readonly step: number;
	readonly onWebhookState: (state: WebhookSubscriptionState | null) => void;
}) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel");
	const channel = overview.channel;
	const webhookEndpoint = overview.developer.endpoints.find(
		(endpoint) => endpoint.id === "meta-webhook",
	);
	const canCheck = Boolean(channel.id) && isConfiguredMetaId(channel.wabaId);

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.webhook}
			step={step}
			title={t("sections.webhook.title")}
			description={t("sections.webhook.description")}
		>
			{webhookEndpoint?.url ? (
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<span className="text-muted-foreground">
						{t("sections.webhook.endpoint")}
					</span>
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
						{webhookEndpoint.url}
					</code>
				</div>
			) : null}

			{canCheck ? (
				<WebhookDeliveryPanel
					// A changed phone or WABA id is a new check, never a reused result.
					key={channelRegistrationKey(channel)}
					channelId={channel.id}
					onStateChange={onWebhookState}
				/>
			) : (
				<p className="text-sm text-muted-foreground">
					{t("webhookDelivery.errors.channel_missing_waba")}
				</p>
			)}
		</SettingsChannelSectionCard>
	);
};
