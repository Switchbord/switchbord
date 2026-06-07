"use client";

import type {
	ConversationClientContext,
	CustomerTravelContext,
} from "@repo/domain";
import { ExternalLinkIcon, ReceiptTextIcon, UsersIcon } from "lucide-react";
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

const formatCurrency = (value: number | undefined, locale: string) => {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		return null;
	}
	return new Intl.NumberFormat(locale, {
		style: "currency",
		currency: "EUR",
		maximumFractionDigits: 0,
	}).format(value);
};

const Chip = ({
	label,
	tone = "muted",
}: {
	readonly label: string;
	readonly tone?: "primary" | "muted";
}) => (
	<span
		className={
			tone === "primary"
				? "inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
				: "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
		}
	>
		{label}
	</span>
);

type TravelTrip = NonNullable<
	NonNullable<CustomerTravelContext["history"]>["lastConfirmedTrip"]
>;

const TripLine = ({
	trip,
	locale,
	perPaxLabel,
}: {
	readonly trip: TravelTrip;
	readonly locale: string;
	readonly perPaxLabel: (price: string) => string;
}) => {
	const perPax = formatCurrency(trip.pricePerPax, locale);
	const parts = [
		trip.destination,
		trip.departureDate,
		typeof trip.paxCount === "number" ? `${trip.paxCount} pax` : undefined,
		perPax ? perPaxLabel(perPax) : undefined,
	].filter((part): part is string => Boolean(part));
	if (parts.length === 0) return null;
	return (
		<div className="text-xs text-muted-foreground">{parts.join(" · ")}</div>
	);
};

const TravelContextSections = ({
	travel,
}: {
	readonly travel: CustomerTravelContext;
}) => {
	const t = useTranslations("inbox.campaignContext");
	const locale = useLocale();

	const { party, preferences, history, commercial, operatorHighlights } =
		travel;

	const familyLine = (() => {
		if (!party) return null;
		const segments: string[] = [];
		if (typeof party.adultsCount === "number") {
			segments.push(t("familyAdults", { count: party.adultsCount }));
		}
		if (typeof party.childrenCount === "number") {
			segments.push(t("familyChildren", { count: party.childrenCount }));
		}
		if (segments.length === 0 && typeof party.typicalPaxCount === "number") {
			segments.push(`${party.typicalPaxCount} pax`);
		}
		if (segments.length === 0) return null;
		const ages =
			party.childrenAges && party.childrenAges.length > 0
				? t("childrenAges", { ages: party.childrenAges.join(", ") })
				: null;
		return `${segments.join(" + ")}${ages ? ` (${ages})` : ""}`;
	})();

	const currentDestinations = preferences?.flowDestinations ?? [];
	const historyDestinations = [
		...(preferences?.confirmedDestinations ?? []),
		...(preferences?.historicalDestinations ?? []),
	].filter((d, i, all) => all.indexOf(d) === i);
	const quotedDestinations = preferences?.quotedDestinations ?? [];
	const hasPreferences =
		currentDestinations.length > 0 ||
		historyDestinations.length > 0 ||
		quotedDestinations.length > 0 ||
		Boolean(preferences?.flowNotes);

	const recentQuotes = (history?.recentQuotes ?? []).slice(0, 3);
	const hasHistory =
		Boolean(history?.lastConfirmedTrip) || recentQuotes.length > 0;

	const budget =
		formatCurrency(commercial?.avgConfirmedPerPax, locale) ??
		formatCurrency(commercial?.lastPerPax, locale);

	return (
		<div className="space-y-3">
			{operatorHighlights && operatorHighlights.length > 0 ? (
				<ul className="space-y-1 text-xs text-foreground">
					{operatorHighlights.slice(0, 5).map((highlight) => (
						<li key={highlight} className="flex gap-1.5">
							<span aria-hidden className="text-muted-foreground">
								•
							</span>
							<span>{highlight}</span>
						</li>
					))}
				</ul>
			) : null}

			{familyLine ? (
				<div className="space-y-1">
					<div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
						<UsersIcon className="size-3.5" aria-hidden />
						{t("familyTitle")}
					</div>
					<div className="text-xs">{familyLine}</div>
				</div>
			) : null}

			{hasPreferences ? (
				<div className="space-y-1.5">
					<div className="text-[11px] font-medium text-muted-foreground">
						{t("preferencesTitle")}
					</div>
					{currentDestinations.length > 0 ? (
						<div className="flex flex-wrap items-center gap-1">
							<span className="text-[11px] text-muted-foreground">
								{t("currentPreferences")}:
							</span>
							{currentDestinations.map((destination) => (
								<Chip key={destination} label={destination} tone="primary" />
							))}
						</div>
					) : null}
					{historyDestinations.length > 0 ? (
						<div className="flex flex-wrap items-center gap-1">
							<span className="text-[11px] text-muted-foreground">
								{t("historyPreferences")}:
							</span>
							{historyDestinations.map((destination) => (
								<Chip key={destination} label={destination} />
							))}
						</div>
					) : null}
					{quotedDestinations.length > 0 ? (
						<div className="flex flex-wrap items-center gap-1">
							<span className="text-[11px] text-muted-foreground">
								{t("quotedPreferences")}:
							</span>
							{quotedDestinations.map((destination) => (
								<Chip key={destination} label={destination} />
							))}
						</div>
					) : null}
					{preferences?.flowNotes ? (
						<div className="text-xs italic text-muted-foreground">
							{t("notesLabel")}: {preferences.flowNotes}
						</div>
					) : null}
				</div>
			) : null}

			{hasHistory ? (
				<div className="space-y-1.5">
					<div className="text-[11px] font-medium text-muted-foreground">
						{t("historyTitle")}
					</div>
					{history?.lastConfirmedTrip ? (
						<div className="rounded-lg border border-border/70 p-2">
							<div className="text-[11px] font-medium">
								{t("lastConfirmedTrip")}
							</div>
							<TripLine
								trip={history.lastConfirmedTrip}
								locale={locale}
								perPaxLabel={(price) => t("perPax", { price })}
							/>
						</div>
					) : null}
					{recentQuotes.length > 0 ? (
						<div className="space-y-0.5">
							<div className="text-[11px] text-muted-foreground">
								{t("recentQuotes")}
							</div>
							{recentQuotes.map((trip, index) => (
								<TripLine
									// biome-ignore lint/suspicious/noArrayIndexKey: quotes have no stable id in the bounded DTO.
									key={`quote-${index}`}
									trip={trip}
									locale={locale}
									perPaxLabel={(price) => t("perPax", { price })}
								/>
							))}
						</div>
					) : null}
				</div>
			) : null}

			{budget ? (
				<div className="space-y-0.5">
					<div className="text-[11px] font-medium text-muted-foreground">
						{t("commercialTitle")}
					</div>
					<div className="text-xs">
						{t("budgetProxy")}: {t("perPax", { price: budget })}
					</div>
				</div>
			) : null}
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
	const snapshotDate = formatSnapshotDate(context.snapshotAt, locale);
	const practices = context.practices.filter((practice) =>
		isSafeTravioUrl(practice.travioUrl),
	);
	const travel = context.travel;
	const hasTravel = Boolean(
		travel &&
			(travel.party ||
				travel.preferences ||
				travel.history ||
				travel.commercial ||
				(travel.operatorHighlights && travel.operatorHighlights.length > 0) ||
				travel.promptSummary),
	);

	// Nothing safe to render — neither practice links nor travel context.
	if (practices.length === 0 && !hasTravel) return null;

	const title = hasTravel ? t("travelTitle") : t("title");

	return (
		<section className="space-y-3">
			<div className="flex items-center gap-2 text-sm font-medium">
				<ReceiptTextIcon
					className="size-4 text-emerald-700 dark:text-emerald-300"
					aria-hidden
				/>
				{title}
			</div>

			{hasTravel && travel ? <TravelContextSections travel={travel} /> : null}

			{practices.length > 0 ? (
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
			) : null}

			<div className="text-[11px] text-muted-foreground">
				{snapshotDate
					? t("updatedLabel", { date: snapshotDate })
					: t("sourceLabel")}
			</div>
		</section>
	);
};
