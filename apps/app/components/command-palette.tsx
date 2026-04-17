"use client";

import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
} from "@repo/design-system/components/ui/command";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	ContactRoundIcon,
	CopyIcon,
	FileTextIcon,
	InboxIcon,
	KeyboardIcon,
	MegaphoneIcon,
	MessageSquareIcon,
	PlusIcon,
	SendIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
} from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useCommandPalette } from "./command-palette-provider";

const RECENTS_STORAGE_KEY = "switchbord.cmdk.recents";
const MAX_STORED_RECENTS = 5;

type RecentConversation = {
	id: string;
	contactName: string;
	preview: string;
	updatedAt: string;
};

type RecentNavEntry = {
	href: string;
	label: string;
	at: string;
};

const navItems: ReadonlyArray<{
	href: Route;
	label: string;
	icon: typeof InboxIcon;
	hint?: string;
}> = [
	{ href: "/inbox" as Route, label: "Inbox", icon: InboxIcon, hint: "g i" },
	{
		href: "/contacts" as Route,
		label: "Contacts",
		icon: ContactRoundIcon,
		hint: "g c",
	},
	{
		href: "/campaigns" as Route,
		label: "Broadcasts",
		icon: MegaphoneIcon,
		hint: "g b",
	},
	{
		href: "/templates" as Route,
		label: "Templates",
		icon: FileTextIcon,
		hint: "g t",
	},
	{
		href: "/operations" as Route,
		label: "Operations",
		icon: ShieldEllipsisIcon,
		hint: "g o",
	},
	{
		href: "/settings/general" as Route,
		label: "Settings",
		icon: Settings2Icon,
		hint: "g s",
	},
];

const isEditableTarget = (target: EventTarget | null): boolean => {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName.toLowerCase();
	if (tag === "input" || tag === "textarea" || tag === "select") return true;
	if (target.isContentEditable) return true;
	return false;
};

const readStoredRecents = (): RecentNavEntry[] => {
	if (typeof window === "undefined") return [];
	try {
		const raw = window.localStorage.getItem(RECENTS_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(entry): entry is RecentNavEntry =>
				typeof entry === "object" &&
				entry !== null &&
				typeof (entry as RecentNavEntry).href === "string" &&
				typeof (entry as RecentNavEntry).label === "string",
		);
	} catch {
		return [];
	}
};

const persistRecent = (entry: Omit<RecentNavEntry, "at">) => {
	if (typeof window === "undefined") return;
	try {
		const existing = readStoredRecents().filter((r) => r.href !== entry.href);
		const next: RecentNavEntry[] = [
			{ ...entry, at: new Date().toISOString() },
			...existing,
		].slice(0, MAX_STORED_RECENTS);
		window.localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// Non-fatal: localStorage may be unavailable (privacy mode, SSR edge).
	}
};

function ShortcutsDialog({
	isOpen,
	onOpenChange,
}: {
	isOpen: boolean;
	onOpenChange: (value: boolean) => void;
}) {
	const rows: ReadonlyArray<{ keys: string[]; description: string }> = [
		{ keys: ["⌘", "K"], description: "Open command palette" },
		{ keys: ["Ctrl", "K"], description: "Open command palette (Win/Linux)" },
		{ keys: ["/"], description: "Open command palette (when not typing)" },
		{ keys: ["⌘", "/"], description: "Switch workspace (coming soon)" },
		{ keys: ["?"], description: "Show this shortcut cheatsheet" },
		{ keys: ["Esc"], description: "Close open dialog" },
		{ keys: ["Enter"], description: "Run selected command" },
	];

	return (
		<Dialog open={isOpen} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>Keyboard shortcuts</DialogTitle>
					<DialogDescription>
						A quick reference for the shortcuts supported in this release.
					</DialogDescription>
				</DialogHeader>
				<ul className="flex flex-col gap-2 text-sm">
					{rows.map((row) => (
						<li
							key={row.description}
							className="flex items-center justify-between gap-4"
						>
							<span className="text-muted-foreground">{row.description}</span>
							<span className="flex items-center gap-1">
								{row.keys.map((k) => (
									<kbd
										key={k}
										className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs"
									>
										{k}
									</kbd>
								))}
							</span>
						</li>
					))}
				</ul>
			</DialogContent>
		</Dialog>
	);
}

export function CommandPalette() {
	const router = useRouter();
	const {
		isOpen,
		open,
		close,
		toggle,
		isShortcutsOpen,
		openShortcuts,
		closeShortcuts,
	} = useCommandPalette();

	const [recentConversations, setRecentConversations] = useState<
		RecentConversation[]
	>([]);
	const [recentNav, setRecentNav] = useState<RecentNavEntry[]>([]);

	// Global keyboard listener: ⌘K / Ctrl+K / "/" / "?"
	useEffect(() => {
		const handler = (event: KeyboardEvent) => {
			// ⌘K / Ctrl+K — always wins, even inside inputs
			if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
				event.preventDefault();
				toggle();
				return;
			}

			// "?" opens the shortcut cheatsheet (only when not typing)
			if (event.key === "?" && !isEditableTarget(event.target)) {
				event.preventDefault();
				openShortcuts();
				return;
			}

			// "/" opens palette (only when not typing)
			if (event.key === "/" && !isEditableTarget(event.target)) {
				event.preventDefault();
				open();
				return;
			}

			// ⌘/ or Ctrl+/ — stub switch-workspace toast
			if (event.key === "/" && (event.metaKey || event.ctrlKey)) {
				event.preventDefault();
				toast.info("Workspace switcher coming soon", {
					description: "Multi-workspace support ships after Alpha.",
				});
			}
		};

		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, [toggle, open, openShortcuts]);

	// Load stored recent nav entries + fetch recent conversations when opened.
	useEffect(() => {
		if (!isOpen) return;

		setRecentNav(readStoredRecents());

		let cancelled = false;
		const controller = new AbortController();
		fetch("/api/internal/recent-conversations", {
			signal: controller.signal,
			credentials: "same-origin",
		})
			.then(async (res) => {
				if (!res.ok) return null;
				return (await res.json()) as { conversations: RecentConversation[] };
			})
			.then((data) => {
				if (cancelled || !data) return;
				setRecentConversations(data.conversations.slice(0, 5));
			})
			.catch(() => {
				// Non-fatal — palette still works without recents.
			});

		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [isOpen]);

	const runNav = useCallback(
		(href: string, label: string) => {
			persistRecent({ href, label });
			close();
			router.push(href as Route);
		},
		[close, router],
	);

	const runQuickAction = useCallback(
		(action: "broadcast" | "template" | "copy-api-key") => {
			close();
			switch (action) {
				case "broadcast":
					router.push("/campaigns/new" as Route);
					break;
				case "template":
					router.push("/templates/new" as Route);
					break;
				case "copy-api-key":
					toast.info("Copy API key", {
						description:
							"Open Settings → API Keys to copy a key — clipboard copy from the palette ships after Alpha.",
					});
					router.push("/settings/api-keys" as Route);
					break;
			}
		},
		[close, router],
	);

	return (
		<>
			<CommandDialog
				open={isOpen}
				onOpenChange={(next) => (next ? open() : close())}
				title="Command palette"
				description="Search navigation, quick actions, and recent conversations."
			>
				<CommandInput
					placeholder="Type a command or search…"
					aria-label="Command palette search"
					autoFocus
				/>
				<CommandList>
					<CommandEmpty>No results found.</CommandEmpty>
					<CommandGroup heading="Navigation">
						{navItems.map((item) => (
							<CommandItem
								key={item.href}
								value={`nav ${item.label}`}
								onSelect={() => runNav(item.href, item.label)}
							>
								<item.icon />
								<span>{item.label}</span>
								{item.hint ? (
									<CommandShortcut>{item.hint}</CommandShortcut>
								) : null}
							</CommandItem>
						))}
					</CommandGroup>
					<CommandSeparator />
					<CommandGroup heading="Quick actions">
						<CommandItem
							value="action create broadcast"
							onSelect={() => runQuickAction("broadcast")}
						>
							<SendIcon />
							<span>Create broadcast</span>
						</CommandItem>
						<CommandItem
							value="action create template"
							onSelect={() => runQuickAction("template")}
						>
							<PlusIcon />
							<span>Create template</span>
						</CommandItem>
						<CommandItem
							value="action copy api key"
							onSelect={() => runQuickAction("copy-api-key")}
						>
							<CopyIcon />
							<span>Copy API key</span>
						</CommandItem>
						<CommandItem
							value="action keyboard shortcuts"
							onSelect={() => {
								close();
								openShortcuts();
							}}
						>
							<KeyboardIcon />
							<span>Keyboard shortcuts</span>
							<CommandShortcut>?</CommandShortcut>
						</CommandItem>
					</CommandGroup>
					{recentConversations.length > 0 ? (
						<>
							<CommandSeparator />
							<CommandGroup heading="Recent conversations">
								{recentConversations.map((conversation) => (
									<CommandItem
										key={conversation.id}
										value={`conversation ${conversation.contactName} ${conversation.preview}`}
										onSelect={() =>
											runNav(
												`/inbox/${conversation.id}`,
												conversation.contactName,
											)
										}
									>
										<MessageSquareIcon />
										<span className="truncate">{conversation.contactName}</span>
										<span className="ml-2 truncate text-muted-foreground text-xs">
											{conversation.preview}
										</span>
									</CommandItem>
								))}
							</CommandGroup>
						</>
					) : null}
					{recentNav.length > 0 ? (
						<>
							<CommandSeparator />
							<CommandGroup heading="Recently visited">
								{recentNav.map((entry) => (
									<CommandItem
										key={entry.href}
										value={`recent ${entry.label}`}
										onSelect={() => runNav(entry.href, entry.label)}
									>
										<InboxIcon />
										<span>{entry.label}</span>
									</CommandItem>
								))}
							</CommandGroup>
						</>
					) : null}
				</CommandList>
			</CommandDialog>
			<ShortcutsDialog
				isOpen={isShortcutsOpen}
				onOpenChange={(next) => (next ? openShortcuts() : closeShortcuts())}
			/>
		</>
	);
}
