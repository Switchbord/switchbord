"use client";

import type { ConversationClientContext } from "@repo/domain";
import { ExternalLinkIcon, ReceiptTextIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

const TRAVIO_DETAIL_ORIGIN = "https://new.travio.it";
const TRAVIO_DETAIL_PATH_RE = /^\/pratiche\/detail\/\d+$/;

const isSafeTravioUrl = (value: string | null | undefined): value is string => {
	if (!value) return false;
	try {
		const url = new URL(value);
		if (url.username || url.password) return false;
		if (url.port && url.port !== "") return false;
		if (url.search || url.hash) return false;
		return (
			url.origin === TRAVIO_DETAIL_ORIGIN &&
			TRAVIO_DETAIL_PATH_RE.test(url.pathname)
		);
	} catch {
		return false;
	}
};

const formatSnapshotDate = (
	value: string | null | undefined,
	locale: string,
) => {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	if (date.getUTCFullYear() < 2000) return null;
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "Europe/Rome",
	}).format(date);
};

export const CampaignClientContextCard = ({
	context,
}: {
	readonly context: ConversationClientContext;
}) => {
	const t = useTranslations("inbox.campaignContext");
	const locale = useLocale();
	const snapshotDate = formatSnapshotDate(context.snapshotAt, locale);
	const practices = context.practices.filter((practice) =>
		isSafeTravioUrl(practice.travioUrl),
	);
	if (practices.length === 0) return null;

	return (
		<section className="space-y-3">
			<div className="flex items-center gap-2 text-sm font-medium">
				<ReceiptTextIcon
					className="size-4 text-emerald-700 dark:text-emerald-300"
					aria-hidden
				/>
				{t("title")}
			</div>
			<div className="space-y-2">
				{practices.map((practice) => (
					<a
						key={practice.travioPraticaId}
						href={practice.travioUrl}
						target="_blank"
						rel="noopener noreferrer"
						className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3 text-sm transition-colors hover:bg-muted/60"
					>
						<span className="min-w-0 truncate font-medium">
							{t("praticaLabel", { id: practice.travioPraticaId })}
						</span>
						<span className="inline-flex shrink-0 items-center gap-1 text-xs text-primary">
							<ExternalLinkIcon className="size-3.5" aria-hidden />
							{t("open")}
						</span>
					</a>
				))}
			</div>
			<div className="text-[11px] text-muted-foreground">
				{t("sourceLabel")}
				{snapshotDate ? ` · ${t("snapshotLabel", { date: snapshotDate })}` : ""}
			</div>
		</section>
	);
};
