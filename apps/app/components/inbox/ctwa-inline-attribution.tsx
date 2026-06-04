"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { MessageCtwaReferral } from "@repo/domain";
import { ExternalLinkIcon, MegaphoneIcon } from "lucide-react";
import Image from "next/image";

interface CtwaInlineAttributionCardProps {
	readonly referral: MessageCtwaReferral;
}

/**
 * Defense-in-depth (mirrors CtwaAttributionCard): only render images served by
 * the Meta CDN allowlist, even though the webhook adapter already drops other
 * hosts before persisting.
 */
const META_CDN_HOST_RE =
	/^https:\/\/(?:[a-z0-9-]+\.)*(?:fbcdn\.net|cdninstagram\.com|fbsbx\.com)(?:\/|$)/i;
const safeImageSrc = (value: string | null | undefined): string | null => {
	if (!value || typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return META_CDN_HOST_RE.test(trimmed) ? trimmed : null;
};

/**
 * Compact, operator-only orange box rendered INLINE in the thread at the point
 * a customer returned via a SUBSEQUENT ad. The first/origin ad stays pinned to
 * the top-of-thread CtwaAttributionCard; this marks each later re-entry so the
 * operator can see exactly which ad brought the customer back, and when.
 *
 * Like the top card, the customer never sees this — it styles operator context
 * layered over the persisted WhatsApp messages.
 */
export const CtwaInlineAttributionCard = ({
	referral,
}: CtwaInlineAttributionCardProps) => {
	const isAd = referral.sourceType === "ad";
	const isEntrypointPrompt = referral.sourceType === "entrypoint_prompt";
	const label = isAd
		? "Tornato da un nuovo annuncio Meta"
		: isEntrypointPrompt
			? "Arrivato da un punto di ingresso Meta"
			: "Tornato da un nuovo post Meta";
	const headline =
		referral.headline ??
		(isAd
			? "Annuncio Meta"
			: isEntrypointPrompt
				? "Messaggio precompilato Meta"
				: "Post Meta");
	const safeImage = safeImageSrc(referral.imageUrl);

	return (
		<aside
			data-testid="ctwa-inline-attribution-card"
			className={cn(
				"mx-auto w-full max-w-3xl rounded-lg border px-3 py-2 text-sm",
				"border-orange-200 bg-orange-50 text-orange-950",
				"dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-100",
				"shadow-sm",
			)}
			aria-label="Nuova origine pubblicitaria Meta — visibile solo all'operatore"
		>
			<div className="flex items-start gap-2.5">
				<MegaphoneIcon
					className="mt-0.5 h-4 w-4 shrink-0 text-orange-600 dark:text-orange-300"
					aria-hidden
				/>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-xs font-semibold uppercase tracking-wide text-orange-700 dark:text-orange-300">
							{label}
						</span>
						<span className="text-[11px] text-orange-700/80 dark:text-orange-300/80">
							solo operatore
						</span>
					</div>
					<p className="mt-0.5 truncate text-sm font-medium text-orange-950 dark:text-orange-100">
						{headline}
					</p>
					{referral.body ? (
						<p className="mt-0.5 line-clamp-2 text-xs text-orange-900/90 dark:text-orange-200/90">
							{referral.body}
						</p>
					) : null}
					{referral.sourceUrl ? (
						<a
							href={referral.sourceUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="mt-1 inline-flex items-center gap-1 text-xs text-orange-800 hover:underline dark:text-orange-200"
						>
							<ExternalLinkIcon className="h-3.5 w-3.5" />
							{isAd ? "Apri link annuncio" : "Apri link post"}
						</a>
					) : null}
				</div>
				{safeImage ? (
					<div className="hidden shrink-0 sm:block">
						<Image
							src={safeImage}
							alt=""
							width={48}
							height={48}
							className="h-12 w-12 rounded object-cover"
							unoptimized
						/>
					</div>
				) : null}
			</div>
		</aside>
	);
};
