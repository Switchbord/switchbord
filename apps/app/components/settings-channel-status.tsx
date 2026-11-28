"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import {
	CheckCircle2Icon,
	CircleHelpIcon,
	Loader2Icon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	CONNECTION_CHECK_IDS,
	type ConnectionCheckId,
	type ConnectionCheckResult,
	type ConnectionChecks,
	type ConnectionStatus,
} from "@/lib/whatsapp-connection-status";
import { CHANNEL_SECTION_IDS } from "./settings-channel-section-card";

// The page's connection badge. It says "Connected" only when every live
// check passes (see lib/whatsapp-connection-status.ts); each check links to
// the section that fixes it.

const CHECK_SECTION: Record<ConnectionCheckId, string> = {
	token: CHANNEL_SECTION_IDS.credentials,
	waba: CHANNEL_SECTION_IDS.credentials,
	registration: CHANNEL_SECTION_IDS.numbers,
	subscription: CHANNEL_SECTION_IDS.webhook,
	callback: CHANNEL_SECTION_IDS.webhook,
};

const STATUS_KEYS = {
	not_configured: "notConfigured",
	checking: "checking",
	connected: "connected",
	attention: "attention",
	unverified: "unverified",
} as const satisfies Record<ConnectionStatus, string>;

const STATUS_TONE: Record<ConnectionStatus, string> = {
	connected:
		"bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800",
	attention:
		"bg-red-50 text-red-700 border-red-200 dark:bg-red-950/30 dark:text-red-400 dark:border-red-800",
	unverified:
		"bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800",
	checking: "text-muted-foreground",
	not_configured: "text-muted-foreground",
};

const ResultIcon = ({ result }: { readonly result: ConnectionCheckResult }) => {
	if (result === "ok") {
		return (
			<CheckCircle2Icon
				aria-hidden="true"
				className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
			/>
		);
	}
	if (result === "failed") {
		return (
			<TriangleAlertIcon
				aria-hidden="true"
				className="size-4 shrink-0 text-red-600 dark:text-red-400"
			/>
		);
	}
	if (result === "pending") {
		return (
			<Loader2Icon
				aria-hidden="true"
				className="size-4 shrink-0 animate-spin text-muted-foreground"
			/>
		);
	}
	return (
		<CircleHelpIcon
			aria-hidden="true"
			className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
		/>
	);
};

export const ChannelConnectionStatus = ({
	status,
	checks,
}: {
	readonly status: ConnectionStatus;
	readonly checks: ConnectionChecks;
}) => {
	const t = useTranslations("settings.channel.status");
	const key = STATUS_KEYS[status];

	return (
		<section
			aria-labelledby="channel-status-heading"
			className="rounded-lg border border-border/70 p-4 md:p-6 space-y-3"
			data-testid="channel-connection-status"
		>
			<div className="flex flex-wrap items-center gap-2">
				<h2
					className="text-base font-semibold tracking-tight"
					id="channel-status-heading"
				>
					{t("title")}
				</h2>
				<Badge
					className={STATUS_TONE[status]}
					data-status={status}
					data-testid="channel-connection-badge"
					role="status"
					variant="outline"
				>
					{t(`states.${key}`)}
				</Badge>
			</div>
			<p className="text-sm text-muted-foreground">{t(`hints.${key}`)}</p>
			{status === "not_configured" ? null : (
				<ul className="grid gap-1.5 sm:grid-cols-2">
					{CONNECTION_CHECK_IDS.map((id) => (
						<li
							className="flex min-w-0 items-center gap-2 text-sm"
							data-result={checks[id]}
							data-testid={`connection-check-${id}`}
							key={id}
						>
							<ResultIcon result={checks[id]} />
							<a
								className="min-w-0 break-words hover:underline"
								href={`#${CHECK_SECTION[id]}`}
							>
								{t(`checks.${id}`)}
							</a>
							<span className="sr-only">{t(`results.${checks[id]}`)}</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
};
