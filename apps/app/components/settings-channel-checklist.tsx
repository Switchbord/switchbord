"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { CheckCircle2Icon, CircleIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

// The server's checklist (resolveOnboardingStatus) carries English labels;
// known items are shown from the locale messages instead, by id. Embedded
// Signup tenants get the descriptions that match how they connected.

const ITEM_KEYS = {
	"workspace-profile": "workspaceProfile",
	"channel-identity": "channelIdentity",
	"meta-access-token": "metaAccessToken",
	"webhook-signing-secret": "webhookSigningSecret",
	"meta-verify-token": "metaVerifyToken",
	"channel-configured": "channelConfigured",
} as const;

type ItemKey = (typeof ITEM_KEYS)[keyof typeof ITEM_KEYS];

const EMBEDDED_SIGNUP_DESCRIPTIONS = new Set<ItemKey>([
	"metaAccessToken",
	"webhookSigningSecret",
	"metaVerifyToken",
]);

/** Where each item is fixed. */
const ITEM_TARGETS: Record<ItemKey, string> = {
	workspaceProfile: "/settings/general",
	channelIdentity: `#${CHANNEL_SECTION_IDS.numbers}`,
	metaAccessToken: `#${CHANNEL_SECTION_IDS.credentials}`,
	webhookSigningSecret: `#${CHANNEL_SECTION_IDS.credentials}`,
	metaVerifyToken: `#${CHANNEL_SECTION_IDS.credentials}`,
	channelConfigured: `#${CHANNEL_SECTION_IDS.numbers}`,
};

const itemKey = (id: string): ItemKey | null =>
	Object.hasOwn(ITEM_KEYS, id) ? ITEM_KEYS[id as keyof typeof ITEM_KEYS] : null;

/** Step 7: what the workspace still needs, for manual and Embedded Signup tenants. */
export const ChannelSetupChecklist = ({ step }: { readonly step: number }) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel.checklist");
	const { onboarding } = overview;
	const embeddedSignup = onboarding.method === "embedded_signup";

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.checklist}
			step={step}
			title={t("title")}
			description={t("description")}
			actions={
				<Badge
					className={
						onboarding.complete
							? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
							: "text-muted-foreground"
					}
					data-testid="channel-checklist-progress"
					variant="outline"
				>
					{t("progress", {
						completed: onboarding.completedCount,
						total: onboarding.totalCount,
					})}
				</Badge>
			}
		>
			<p
				className="text-sm text-muted-foreground"
				data-testid="checklist-method"
			>
				{embeddedSignup ? t("methodEmbeddedSignup") : t("methodManual")}
			</p>
			<ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
				{onboarding.checklist.map((item) => {
					const key = itemKey(item.id);
					const label = key ? t(`items.${key}.label`) : item.label;
					const description = key
						? embeddedSignup && EMBEDDED_SIGNUP_DESCRIPTIONS.has(key)
							? t(
									`items.${key}.embeddedDescription` as "items.metaAccessToken.embeddedDescription",
								)
							: t(`items.${key}.description`)
						: item.description;
					return (
						<li
							className="rounded-xl border border-border/70 p-4"
							data-complete={item.complete}
							data-testid={`checklist-item-${item.id}`}
							key={item.id}
						>
							<div className="flex items-start justify-between gap-3">
								<div className="flex min-w-0 items-start gap-2">
									{item.complete ? (
										<CheckCircle2Icon
											aria-hidden="true"
											className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
										/>
									) : (
										<CircleIcon
											aria-hidden="true"
											className="mt-0.5 size-4 shrink-0 text-muted-foreground/50"
										/>
									)}
									{key && !item.complete ? (
										<a
											className="font-medium text-sm hover:underline"
											href={ITEM_TARGETS[key]}
										>
											{label}
										</a>
									) : (
										<span className="font-medium text-sm">{label}</span>
									)}
								</div>
								<Badge
									className={
										item.complete
											? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
											: "text-muted-foreground"
									}
									variant="outline"
								>
									{item.complete ? t("done") : t("todo")}
								</Badge>
							</div>
							<p className="mt-2 text-sm text-muted-foreground">
								{description}
							</p>
						</li>
					);
				})}
			</ul>
		</SettingsChannelSectionCard>
	);
};
