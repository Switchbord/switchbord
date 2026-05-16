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

const TRAVIO_DETAIL_ORIGIN = "https://new.travio.it";
const TRAVIO_DETAIL_PATH_RE = /^\/pratiche\/detail\/\d+$/;

const isSafeTravioUrl = (value: string | null | undefined): value is string => {
	if (!value) return false;
	try {
		const url = new URL(value);
		return (
			url.origin === TRAVIO_DETAIL_ORIGIN &&
			TRAVIO_DETAIL_PATH_RE.test(url.pathname)
		);
	} catch {
		return false;
	}
};

const formatDate = (value: string | null | undefined) => {
	if (!value) return null;
	const [year, month, day] = value.split("-").map(Number);
	if (!year || !month || !day) return value;
	return new Intl.DateTimeFormat("it-IT", {
		day: "numeric",
		month: "short",
		year: "numeric",
	}).format(new Date(Date.UTC(year, month - 1, day)));
};

const formatDateRange = (
	start: string | null | undefined,
	end: string | null | undefined,
) => {
	const formattedStart = formatDate(start);
	const formattedEnd = formatDate(end);
	if (formattedStart && formattedEnd)
		return `${formattedStart} - ${formattedEnd}`;
	return formattedStart ?? formattedEnd ?? null;
};

const formatMoney = (cents: number | null | undefined, currency: string) => {
	if (typeof cents !== "number" || !Number.isFinite(cents)) return null;
	return new Intl.NumberFormat("it-IT", {
		style: "currency",
		currency,
	}).format(cents / 100);
};

const familyLabel = (context: ConversationClientContext) => {
	const { childrenAges, childrenCount, adults } = context.family;
	const parts: string[] = [];
	if (typeof adults === "number" && adults > 0) {
		parts.push(`${adults} adult${adults === 1 ? "o" : "i"}`);
	}
	if (childrenAges.length > 0) {
		parts.push(
			`${childrenAges.length} bambin${childrenAges.length === 1 ? "o" : "i"}: ${childrenAges.join(
				", ",
			)} anni`,
		);
	} else if (childrenCount && childrenCount > 0) {
		parts.push(`${childrenCount} bambin${childrenCount === 1 ? "o" : "i"}`);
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
}: {
	readonly reservation: ClientReservationSnapshot;
}) => {
	const dates = formatDateRange(reservation.startDate, reservation.endDate);
	const price = formatMoney(reservation.grossPriceCents, reservation.currency);
	const safeUrl = isSafeTravioUrl(reservation.travioUrl)
		? reservation.travioUrl
		: null;
	return (
		<div className="rounded-lg border border-border/70 p-3 text-sm">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div className="truncate font-medium">
						{reservation.resortName ?? "Prenotazione Travio"}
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
	const safeTravioUrl = isSafeTravioUrl(context.travioUrl)
		? context.travioUrl
		: null;
	const dates = formatDateRange(context.targetStartDate, context.targetEndDate);
	const price = formatMoney(context.grossPriceCents, context.currency);
	const family = familyLabel(context);
	return (
		<section className="space-y-3">
			<div className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2 text-sm font-medium">
					<ReceiptTextIcon className="size-4 text-emerald-700 dark:text-emerald-300" />
					Contesto campagna
				</div>
				{safeTravioUrl && context.travioPraticaId ? (
					<a
						href={safeTravioUrl}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
					>
						<ExternalLinkIcon className="size-3.5" aria-hidden />
						Apri pratica {context.travioPraticaId}
					</a>
				) : context.travioPraticaId ? (
					<span className="text-xs text-muted-foreground">
						Pratica {context.travioPraticaId}
					</span>
				) : null}
			</div>
			<div className="grid grid-cols-1 gap-3">
				<Fact label="Resort" value={context.resortName} icon={HotelIcon} />
				<Fact label="Date target" value={dates} icon={CalendarDaysIcon} />
				<Fact
					label="Prezzo lordo quotato"
					value={price}
					icon={ReceiptTextIcon}
				/>
				<Fact label="Famiglia" value={family} icon={BabyIcon} />
			</div>
			{context.lastReservations.length > 0 ? (
				<div className="space-y-2">
					<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Ultime prenotazioni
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
								/>
							);
						})}
					</div>
				</div>
			) : null}
			<div className="text-[11px] text-muted-foreground">
				Fonte {context.source}
				{context.snapshotAt
					? ` · snapshot ${new Date(context.snapshotAt).toLocaleDateString("it-IT")}`
					: ""}
			</div>
		</section>
	);
};
