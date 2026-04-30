"use client";

import { RelativeTime } from "@repo/design-system/components/ui/relative-time";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import { ArchiveIcon, ChevronUpIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";

interface ArchiveDrawerProps {
	onSelect: (id: string) => void;
	selectedId: string | null;
	onLoadArchived: () => Promise<Conversation[]>;
}

export const ArchiveDrawer = ({
	onSelect,
	selectedId,
	onLoadArchived,
}: ArchiveDrawerProps) => {
	const t = useTranslations("inbox.workspace");
	const [isOpen, setIsOpen] = useState(false);
	const [conversations, setConversations] = useState<Conversation[]>([]);
	const [isLoading, setIsLoading] = useState(false);

	const open = useCallback(async () => {
		setIsOpen(true);
		setIsLoading(true);
		try {
			const loaded = await onLoadArchived();
			setConversations(loaded);
		} finally {
			setIsLoading(false);
		}
	}, [onLoadArchived]);

	const toggle = useCallback(() => {
		if (isOpen) {
			setIsOpen(false);
		} else {
			void open();
		}
	}, [isOpen, open]);

	return (
		<div className="relative flex-none border-t-2 border-zinc-700 dark:border-zinc-300">
			{/* Tab handle — always visible at the bottom of the conversation list */}
			<button
				type="button"
				onClick={toggle}
				className={cn(
					"flex w-full items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors",
					"bg-muted/40 hover:bg-muted/70",
					isOpen && "bg-muted/70",
				)}
				aria-expanded={isOpen}
				aria-label={isOpen ? t("archive.closeDrawer") : t("archive.openDrawer")}
			>
				<ArchiveIcon className="size-4 shrink-0 text-muted-foreground" />
				<span>{t("archive.tab")}</span>
				<ChevronUpIcon
					className={cn(
						"ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-200",
						isOpen && "rotate-180",
					)}
				/>
			</button>

			{/* Drawer panel — slides up from the tab */}
			{isOpen && (
				<div
					className={cn(
						"absolute bottom-full left-0 right-0 z-20",
						"flex h-[50vh] flex-col",
						"border-2 border-b-0 border-zinc-700 dark:border-zinc-300",
						"bg-background/98 backdrop-blur",
					)}
				>
					<div className="flex flex-none items-center gap-2 border-b border-border/70 px-4 py-2">
						<ArchiveIcon className="size-3.5 text-muted-foreground" />
						<span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							{t("archive.drawerTitle")}
						</span>
					</div>

					<ScrollArea className="min-h-0 flex-1">
						{isLoading ? (
							<div className="flex justify-center py-8">
								<span className="animate-pulse text-sm text-muted-foreground">
									{t("archive.loading")}
								</span>
							</div>
						) : conversations.length === 0 ? (
							<div className="flex justify-center py-8">
								<span className="text-sm text-muted-foreground">
									{t("archive.empty")}
								</span>
							</div>
						) : (
							<div>
								{conversations.map((c) => (
									<button
										key={c.id}
										type="button"
										onClick={() => {
											onSelect(c.id);
											setIsOpen(false);
										}}
										className={cn(
											"flex w-full flex-col gap-0.5 border-b border-border/40 px-4 py-3 text-left transition-colors",
											"hover:bg-muted/50",
											c.id === selectedId && "bg-muted",
										)}
									>
										<div className="flex items-center justify-between gap-2">
											<span className="min-w-0 flex-1 truncate text-sm font-medium">
												{c.contact.name || c.contact.phoneNumber}
											</span>
											{c.archivedAt && (
												<RelativeTime
													value={c.archivedAt}
													className="shrink-0 text-xs text-muted-foreground"
												/>
											)}
										</div>
										<div className="truncate text-xs text-muted-foreground">
											{c.messages.at(-1)?.body ?? "—"}
										</div>
									</button>
								))}
							</div>
						)}
					</ScrollArea>
				</div>
			)}
		</div>
	);
};
