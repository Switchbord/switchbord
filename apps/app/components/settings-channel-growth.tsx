"use client";

import { useTranslations } from "next-intl";
import { isPlaceholder } from "@/lib/channel-settings-view";
import { ClickToChatGenerator } from "./click-to-chat-generator";
import { QrCodeCard } from "./qr-code-card";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

/** Step 6: QR code and click-to-chat links for the default number. */
export const ChannelGrowthSection = ({ step }: { readonly step: number }) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel");
	const e164 = overview.channel.phoneNumberE164;
	const digits = isPlaceholder(e164) ? "" : e164.replace(/[^0-9]/g, "");

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.growth}
			step={step}
			title={t("sections.growth.title")}
			description={t("sections.growth.description")}
		>
			{digits ? (
				<div className="space-y-8">
					<div className="space-y-4">
						<div className="space-y-1">
							<h3 className="text-sm font-semibold">{t("qr.title")}</h3>
							<p className="text-sm text-muted-foreground">
								{t("qr.description")}
							</p>
						</div>
						<QrCodeCard phoneNumber={digits} />
					</div>
					<div className="space-y-4 border-t border-border/70 pt-6">
						<div className="space-y-1">
							<h3 className="text-sm font-semibold">
								{t("clickToChat.title")}
							</h3>
							<p className="text-sm text-muted-foreground">
								{t("clickToChat.description")}
							</p>
						</div>
						<ClickToChatGenerator phoneNumber={digits} />
					</div>
				</div>
			) : (
				<p className="text-sm text-muted-foreground">
					{t("sections.growth.needsPhone")}
				</p>
			)}
		</SettingsChannelSectionCard>
	);
};
