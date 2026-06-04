"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { cn } from "@repo/design-system/lib/utils";
import type { ConversationAttributionSummary } from "@repo/domain";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	ExternalLinkIcon,
	MegaphoneIcon,
	RefreshCwIcon,
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface CtwaAttributionCardProps {
	readonly attribution: ConversationAttributionSummary;
	readonly conversationId: string;
}

/**
 * Defense-in-depth (BORD-405 review): the webhook adapter already drops
 * non-Meta-CDN image URLs before persisting, but render-time guard means a
 * historic row predating that fix still won't issue a request to a bad host.
 */
const META_CDN_HOST_RE =
	/^https:\/\/(?:[a-z0-9-]+\.)*(?:fbcdn\.net|cdninstagram\.com|fbsbx\.com)(?:\/|$)/i;
const safeImageSrc = (value: string | null | undefined): string | null => {
	if (!value || typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return META_CDN_HOST_RE.test(trimmed) ? trimmed : null;
};

const Field = ({
	label,
	value,
	href,
	mono,
}: {
	label: string;
	value: string | null | undefined;
	href?: string | null;
	mono?: boolean;
}) => {
	if (!value) return null;
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-[10px] uppercase tracking-wide text-orange-700 dark:text-orange-300">
				{label}
			</span>
			{href ? (
				<a
					href={href}
					target="_blank"
					rel="noopener noreferrer"
					className={cn(
						"break-all text-orange-900 dark:text-orange-100 underline-offset-2 hover:underline",
						mono && "font-mono text-xs",
					)}
				>
					{value}
				</a>
			) : (
				<span
					className={cn(
						"break-words text-orange-900 dark:text-orange-100",
						mono && "font-mono text-xs",
					)}
				>
					{value}
				</span>
			)}
		</div>
	);
};

const isAdReferral = (attribution: ConversationAttributionSummary) =>
	attribution.sourceType === "ad";

const isPostReferral = (attribution: ConversationAttributionSummary) =>
	attribution.sourceType === "post";

const isStatusOnlyReferralConversion = (
	attribution: ConversationAttributionSummary,
) => attribution.sourceType === "referral_conversion";

const isEntrypointPromptReferral = (
	attribution: ConversationAttributionSummary,
) => attribution.sourceType === "entrypoint_prompt";

const formatStatus = (attribution: ConversationAttributionSummary) => {
	if (isStatusOnlyReferralConversion(attribution)) {
		return { label: "tracciato da stato", tone: "muted" } as const;
	}
	if (isEntrypointPromptReferral(attribution)) {
		return { label: "messaggio precompilato", tone: "muted" } as const;
	}
	if (!isAdReferral(attribution)) {
		return { label: "organico/post", tone: "muted" } as const;
	}
	const status = attribution.enrichmentStatus;
	if (!status || status === "pending")
		return { label: "in coda", tone: "muted" } as const;
	if (status === "enriched")
		return { label: "arricchito", tone: "ok" } as const;
	if (status === "failed") return { label: "errore", tone: "warn" } as const;
	return { label: "non disponibile", tone: "muted" } as const;
};

/**
 * BORD-405: Operator-only orange info card rendered above the message thread
 * for any CTWA-attributed conversation. Displays the original ad referral
 * payload plus Meta Marketing API enrichment (campaign/adset/ad/creative
 * names) so operators know exactly which ad the customer clicked.
 *
 * The "operator-only" claim is purely about styling intent — the customer
 * never sees this view of the conversation. WhatsApp messages are persisted
 * separately and rendered in the message bubbles below this card.
 */
export const CtwaAttributionCard = ({
	attribution,
	conversationId,
}: CtwaAttributionCardProps) => {
	const router = useRouter();
	const [expanded, setExpanded] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [refreshError, setRefreshError] = useState<string | null>(null);
	const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
	const isAd = isAdReferral(attribution);
	const isPost = isPostReferral(attribution);
	const isStatusOnlyReferral = isStatusOnlyReferralConversion(attribution);
	const isEntrypointPrompt = isEntrypointPromptReferral(attribution);
	const status = formatStatus(attribution);
	const sourceLabel = isAd
		? "Annuncio Meta"
		: isPost
			? "Post Meta"
			: isEntrypointPrompt
				? "Punto ingresso Meta"
				: "Referral Meta";
	const headlineLabel =
		(isAd
			? (attribution.metaCampaignName ?? attribution.metaAdName)
			: attribution.headline) ??
		attribution.headline ??
		sourceLabel;
	const safeImage = safeImageSrc(attribution.imageUrl);

	const refreshEndpoint = `/api/conversations/${conversationId}/attribution/refresh`;
	const handleRefresh = async () => {
		setRefreshing(true);
		setRefreshError(null);
		try {
			const response = await fetch(refreshEndpoint, { method: "POST" });
			if (!response.ok) {
				const body = (await response.json().catch(() => ({}))) as {
					error?: string;
				};
				setRefreshError(body.error ?? `HTTP ${response.status}`);
				return;
			}
			// Re-fetch the server-rendered conversation list so the merged
			// `attribution` payload picks up the new enrichment without losing
			// the operator's scroll position, draft message, or unrelated UI
			// state. The Next.js App Router will re-run all RSC fetches that
			// the inbox page subscribes to.
			router.refresh();
			setRefreshedAt(new Date().toISOString());
		} catch (error) {
			setRefreshError(error instanceof Error ? error.message : String(error));
		} finally {
			setRefreshing(false);
		}
	};

	return (
		<aside
			data-testid="ctwa-attribution-card"
			className={cn(
				"mx-auto mb-3 w-full max-w-3xl rounded-lg border-2 px-4 py-3 text-sm",
				"border-orange-200 bg-orange-50 text-orange-950",
				"dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-100",
				"shadow-sm",
			)}
			aria-label="Origine pubblicitaria Meta — visibile solo all'operatore"
		>
			<div className="flex items-start gap-3">
				<MegaphoneIcon
					className="mt-0.5 h-4 w-4 shrink-0 text-orange-600 dark:text-orange-300"
					aria-hidden
				/>
				<div className="flex-1 min-w-0">
					<div className="flex flex-wrap items-center gap-2">
						<span className="font-semibold">{sourceLabel}</span>
						<Badge
							variant="outline"
							className={cn(
								"border-orange-300 text-orange-700 dark:border-orange-700 dark:text-orange-200",
								status.tone === "warn" &&
									"border-red-300 text-red-700 dark:border-red-700 dark:text-red-200",
							)}
						>
							{status.label}
						</Badge>
						<span className="text-xs text-orange-700/80 dark:text-orange-300/80">
							solo operatore — il cliente non vede questa scheda
						</span>
					</div>
					<p className="mt-1 truncate text-sm text-orange-950 dark:text-orange-100">
						{headlineLabel}
					</p>
					{isStatusOnlyReferral ? (
						<p className="mt-1 line-clamp-2 text-xs text-orange-900/90 dark:text-orange-200/90">
							Meta sent only referral-conversion status metadata for this
							thread, so no ad/form content was available in the message
							payload.
						</p>
					) : null}
					{attribution.adBodyPreview ? (
						<p className="mt-1 line-clamp-2 text-xs text-orange-900/90 dark:text-orange-200/90">
							{attribution.adBodyPreview}
						</p>
					) : null}
				</div>
				{safeImage ? (
					<div className="hidden sm:block shrink-0">
						<Image
							src={safeImage}
							alt=""
							width={64}
							height={64}
							className="h-16 w-16 rounded object-cover"
							unoptimized
						/>
					</div>
				) : null}
			</div>

			<div className="mt-2 flex flex-wrap items-center gap-2">
				<Collapsible
					open={expanded}
					onOpenChange={setExpanded}
					className="w-full"
				>
					<CollapsibleTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 px-2 text-xs text-orange-800 hover:bg-orange-100 dark:text-orange-200 dark:hover:bg-orange-900"
						>
							{expanded ? (
								<>
									<ChevronUpIcon className="h-3.5 w-3.5" />
									Nascondi dettagli
								</>
							) : (
								<>
									<ChevronDownIcon className="h-3.5 w-3.5" />
									Mostra dettagli
								</>
							)}
						</Button>
					</CollapsibleTrigger>
					{isAd ? (
						<Button
							variant="ghost"
							size="sm"
							onClick={handleRefresh}
							disabled={refreshing}
							className="ml-1 h-7 px-2 text-xs text-orange-800 hover:bg-orange-100 dark:text-orange-200 dark:hover:bg-orange-900"
						>
							<RefreshCwIcon
								className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
							/>
							{refreshing ? "Aggiornamento..." : "Aggiorna da Meta"}
						</Button>
					) : null}
					{attribution.sourceUrl ? (
						<a
							href={attribution.sourceUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex h-7 items-center gap-1 px-2 text-xs text-orange-800 hover:underline dark:text-orange-200"
						>
							<ExternalLinkIcon className="h-3.5 w-3.5" />
							{isAd
								? "Apri link annuncio"
								: isPost
									? "Apri link post"
									: "Apri link Meta"}
						</a>
					) : null}
					{refreshError ? (
						<span className="ml-2 text-xs text-red-700 dark:text-red-300">
							Errore aggiornamento: {refreshError}
						</span>
					) : refreshedAt ? (
						<span className="ml-2 text-xs text-green-700 dark:text-green-300">
							Aggiornato {new Date(refreshedAt).toLocaleTimeString("it-IT")}
						</span>
					) : null}
					<CollapsibleContent>
						<div className="mt-3 grid grid-cols-1 gap-3 border-t border-orange-200 pt-3 sm:grid-cols-2 dark:border-orange-800">
							<Field
								label="Campagna"
								value={
									attribution.metaCampaignName ?? attribution.metaCampaignId
								}
							/>
							<Field
								label="Adset"
								value={attribution.metaAdsetName ?? attribution.metaAdsetId}
							/>
							<Field
								label="Annuncio"
								value={attribution.metaAdName ?? attribution.metaAdId}
							/>
							<Field
								label="Creatività"
								value={
									attribution.creativeName ?? attribution.creativeId ?? null
								}
							/>
							<Field label="Headline" value={attribution.headline} />
							<Field label="Tipo sorgente" value={attribution.sourceType} />
							<Field
								label="Source URL"
								value={attribution.sourceUrl}
								href={attribution.sourceUrl}
							/>
							<Field
								label="Welcome message"
								value={attribution.welcomeMessageText}
							/>
							<Field label="Source ID" value={attribution.sourceId} mono />
							<Field label="Tipo media" value={attribution.mediaType} />
							<Field label="UTM Source" value={attribution.utmSource} />
							<Field label="UTM Medium" value={attribution.utmMedium} />
							<Field label="UTM Campaign" value={attribution.utmCampaign} />
							<Field label="UTM Content" value={attribution.utmContent} />
							<Field label="UTM Term" value={attribution.utmTerm} />
							<Field label="fbclid" value={attribution.fbclid} mono />
							<Field
								label="Prima visita"
								value={
									attribution.firstSeenAt
										? new Date(attribution.firstSeenAt).toLocaleString("it-IT")
										: null
								}
							/>
							<Field
								label="Ultimo arricchimento"
								value={
									attribution.enrichmentAttemptedAt
										? new Date(
												attribution.enrichmentAttemptedAt,
											).toLocaleString("it-IT")
										: null
								}
							/>
							{attribution.enrichmentError ? (
								<div className="sm:col-span-2">
									<Field
										label="Errore arricchimento"
										value={attribution.enrichmentError}
									/>
								</div>
							) : null}
							{attribution.adBodyPreview ? (
								<div className="sm:col-span-2">
									<Field
										label="Corpo annuncio"
										value={attribution.adBodyPreview}
									/>
								</div>
							) : null}
						</div>
					</CollapsibleContent>
				</Collapsible>
			</div>
		</aside>
	);
};
