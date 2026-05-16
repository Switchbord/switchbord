"use client";

import { cn } from "@repo/design-system/lib/utils";
import type {
	ClientReservationSnapshot,
	ConversationClientContext,
} from "@repo/domain";
import {
	BabyIcon,
	CalendarDaysIcon,
	ExternalLinkIcon,
	HotelIcon,
	ReceiptTextIcon,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

const TRAVIO_DETAIL_ORIGIN = "https://new.travio.it";
const TRAVIO_DETAIL_PATH_RE = /^\/pratiche\/detail\/\d+$/;

const isSafeTravioUrl = (value: string | null | undefined): value is string => {
	if (!value) return false;
	try {
		const url = new URL(value);
		// Reject embedded credentials, ports, search, hash — only the literal
		// origin + numeric detail path is allowed.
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

const formatDate = (value: string | null | undefined, locale: string) => {
	if (!value) return null;
	const [year, month, day] = value.split("-").map(Number);
	if (!year || !month || !day) return value;
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "Europe/Rome",
	}).format(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)));
};

const formatDateRange = (
	start: string | null | undefined,
	end: string | null | undefined,
	locale: string,
) => {
	const formattedStart = formatDate(start, locale);
	const formattedEnd = formatDate(end, locale);
	if (formattedStart && formattedEnd)
		return `${formattedStart} – ${formattedEnd}`;
	return formattedStart ?? formattedEnd ?? null;
};

const formatMoney = (
	cents: number | null | undefined,
	currency: string,
	locale: string,
) => {
	if (typeof cents !== "number" || !Number.isFinite(cents)) return null;
	const upperCurrency = currency.toUpperCase();
	if (!/^[A-Z]{3}$/.test(upperCurrency)) return null;
	try {
		return new Intl.NumberFormat(locale, {
			style: "currency",
			currency: upperCurrency,
		}).format(cents / 100);
	} catch {
		return null;
	}
};

const formatSnapshotDate = (
	value: string | null | undefined,
	locale: string,
) => {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	// Guard against falsy epoch-ish payloads ('0', '', invalid dates that parse
	// to 1970 on certain runtimes) — anything before 2000 is treated as missing.
	if (date.getUTCFullYear() < 2000) return null;
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "Europe/Rome",
	}).format(date);
};

const familyLabel = (
	context: ConversationClientContext,
	t: ReturnType<typeof useTranslations>,
) => {
	const { childrenAges, childrenCount, adults } = context.family;
	const parts: string[] = [];
	if (typeof adults === "number" && adults > 0) {
		parts.push(
			adults === 1
				? t("familyAdult_one", { count: adults })
				: t("familyAdult_other", { count: adults }),
		);
	}
	if (childrenAges.length > 0) {
		const ages = childrenAges.join(", ");
		parts.push(
			childrenAges.length === 1
				? t("familyChildrenWithAges_one", { count: childrenAges.length, ages })
				: t("familyChildrenWithAges_other", {
						count: childrenAges.length,
						ages,
					}),
		);
	} else if (childrenCount && childrenCount > 0) {
		parts.push(
			childrenCount === 1
				? t("familyChildren_one", { count: childrenCount })
				: t("familyChildren_other", { count: childrenCount }),
		);
	}
	return parts.length > 0 ? parts.join(" · ") : null;
};

const Fact = ({
	label,
	value,
	icon: Icon,
	className,
}: {
	readonly label: string;
	readonly value: string | null | undefined;
	readonly icon: typeof HotelIcon;
	readonly className?: string;
}) => {
	if (!value) return null;
	return (
		<div className={cn("rounded-lg border border-border/70 p-3", className)}>
			<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
				<Icon className="size-3.5" aria-hidden />
				{label}
			</div>
			<div className="mt-1 break-words text-sm font-medium text-foreground">
				{value}
			</div>
		</div>
	);
};

const ReservationRow = ({
	reservation,
	locale,
	t,
}: {
	readonly reservation: ClientReservationSnapshot;
	readonly locale: string;
	readonly t: ReturnType<typeof useTranslations>;
}) => {
	const dates = formatDateRange(
		reservation.startDate,
		reservation.endDate,
		locale,
	);
	const price = formatMoney(
		reservation.grossPriceCents,
		reservation.currency,
		locale,
	);
	const safeUrl = isSafeTravioUrl(reservation.travioUrl)
		? reservation.travioUrl
		: null;
	return (
		<div className="rounded-lg border border-border/70 p-3 text-sm">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div className="truncate font-medium">
						{reservation.resortName ?? t("fallbackReservation")}
					</div>
					<div className="mt-1 text-xs text-muted-foreground">
						{[dates, price].filter(Boolean).join(" · ")}
					</div>
				</div>
				{safeUrl && reservation.travioPraticaId ? (
					<a
						href={safeUrl}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex shrink-0 items-center gap-1 text-xs text-primary hover:underline"
					>
						<ExternalLinkIcon className="size-3.5" aria-hidden />
						{reservation.travioPraticaId}
					</a>
				) : null}
			</div>
		</div>
	);
};

export const CampaignClientContextCard = ({
	context,
}: {
	readonly context: ConversationClientContext;
}) => {
	const t = useTranslations("inbox.campaignContext");
	const locale = useLocale();
	const safeTravioUrl = isSafeTravioUrl(context.travioUrl)
		? context.travioUrl
		: null;
	const dates = formatDateRange(
		context.targetStartDate,
		context.targetEndDate,
		locale,
	);
	const price = formatMoney(context.grossPriceCents, context.currency, locale);
	const family = familyLabel(context, t);
	const snapshotDate = formatSnapshotDate(context.snapshotAt, locale);
	return (
		<section className="space-y-3">
			<div className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2 text-sm font-medium">
					<ReceiptTextIcon className="size-4 text-emerald-700 dark:text-emerald-300" />
					{t("title")}
				</div>
				{safeTravioUrl && context.travioPraticaId ? (
					<a
						href={safeTravioUrl}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
					>
						<ExternalLinkIcon className="size-3.5" aria-hidden />
						{t("openPratica", { id: context.travioPraticaId })}
					</a>
				) : context.travioPraticaId ? (
					<span className="text-xs text-muted-foreground">
						{t("praticaLabel", { id: context.travioPraticaId })}
					</span>
				) : null}
			</div>
			<div className="grid grid-cols-1 gap-3">
				<Fact label={t("resort")} value={context.resortName} icon={HotelIcon} />
				<Fact label={t("targetDates")} value={dates} icon={CalendarDaysIcon} />
				<Fact
					label={t("grossPriceQuoted")}
					value={price}
					icon={ReceiptTextIcon}
				/>
				<Fact label={t("family")} value={family} icon={BabyIcon} />
			</div>
			{context.lastReservations.length > 0 ? (
				<div className="space-y-2">
					<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						{t("lastReservations")}
					</div>
					<div className="space-y-2">
						{context.lastReservations.map((reservation) => {
							const key = [
								reservation.travioPraticaId,
								reservation.resortName,
								reservation.startDate,
								reservation.endDate,
							]
								.filter(Boolean)
								.join(":");
							return (
								<ReservationRow
									key={key || reservation.travioUrl || "reservation"}
									reservation={reservation}
									locale={locale}
									t={t}
								/>
							);
						})}
					</div>
				</div>
			) : null}
			<div className="text-[11px] text-muted-foreground">
				{t("sourceLabel", { source: context.source })}
				{snapshotDate ? ` · ${t("snapshotLabel", { date: snapshotDate })}` : ""}
			</div>
		</section>
	);
};
