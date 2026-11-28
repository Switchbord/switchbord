import type { ReactNode } from "react";

/** Section ids, in setup order. Also the page's in-page anchors. */
export const CHANNEL_SECTION_IDS = {
	credentials: "channel-credentials",
	numbers: "channel-numbers",
	webhook: "channel-webhook",
	autoReply: "channel-auto-reply",
	marketing: "channel-marketing",
	growth: "channel-growth",
	checklist: "channel-checklist",
} as const;

/**
 * One numbered step of the WhatsApp settings page: an h2 the section is
 * labelled by, an optional description and header actions.
 */
export const SettingsChannelSectionCard = ({
	id,
	step,
	title,
	description,
	actions,
	children,
}: {
	readonly id: string;
	readonly step?: number;
	readonly title: string;
	readonly description?: ReactNode;
	readonly actions?: ReactNode;
	readonly children: ReactNode;
}) => {
	const headingId = `${id}-heading`;
	return (
		<section
			aria-labelledby={headingId}
			className="scroll-mt-6 rounded-lg border border-border/70 p-4 md:p-6 space-y-6 min-w-0"
			data-testid="channel-settings-section"
			id={id}
		>
			<div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
				<div className="flex min-w-0 items-start gap-3">
					{step ? (
						<span
							aria-hidden="true"
							className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-xs font-semibold text-muted-foreground"
						>
							{step}
						</span>
					) : null}
					<div className="min-w-0 space-y-1">
						<h2
							className="text-base font-semibold tracking-tight"
							id={headingId}
						>
							{title}
						</h2>
						{description ? (
							<p className="text-sm text-muted-foreground">{description}</p>
						) : null}
					</div>
				</div>
				{actions ? (
					<div className="flex flex-col gap-2 sm:flex-row">{actions}</div>
				) : null}
			</div>
			{children}
		</section>
	);
};
