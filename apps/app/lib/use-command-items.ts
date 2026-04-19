"use client";

import {
	BarChart3Icon,
	BotIcon,
	CreditCardIcon,
	FileTextIcon,
	KeyIcon,
	MegaphoneIcon,
	MessageSquareIcon,
	PlusIcon,
	RadioIcon,
	SendIcon,
	Settings2Icon,
	UsersIcon,
	WebhookIcon,
} from "lucide-react";
import type { Route } from "next";
import type { useRouter } from "next/navigation";
import { useCallback, useMemo } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CommandCategory = "navigation" | "actions" | "settings";

export type CommandItem = {
	/** Unique identifier used as the cmdk value */
	id: string;
	/** Display label */
	label: string;
	/** Lucide icon component */
	icon: React.ComponentType<{ className?: string }>;
	/** Section this item belongs to */
	category: CommandCategory;
	/** Keyboard shortcut hint (e.g. "⌘1") — shown but not wired here */
	shortcut?: string;
	/** Callback invoked when the item is selected */
	onSelect: () => void;
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useCommandItems(router: ReturnType<typeof useRouter>) {
	const navigate = useCallback(
		(path: string) => {
			router.push(path as Route);
		},
		[router],
	);

	const items = useMemo<CommandItem[]>(
		() => [
			// ── Navigation ──────────────────────────────────────────────────────
			{
				id: "nav-inbox",
				label: "Inbox",
				icon: MessageSquareIcon,
				category: "navigation",
				shortcut: "⌘1",
				onSelect: () => navigate("/inbox"),
			},
			{
				id: "nav-contacts",
				label: "Contacts",
				icon: UsersIcon,
				category: "navigation",
				shortcut: "⌘2",
				onSelect: () => navigate("/contacts"),
			},
			{
				id: "nav-templates",
				label: "Templates",
				icon: FileTextIcon,
				category: "navigation",
				shortcut: "⌘3",
				onSelect: () => navigate("/templates"),
			},
			{
				id: "nav-campaigns",
				label: "Campaigns",
				icon: MegaphoneIcon,
				category: "navigation",
				shortcut: "⌘4",
				onSelect: () => navigate("/campaigns"),
			},
			{
				id: "nav-broadcasts",
				label: "Broadcasts",
				icon: RadioIcon,
				category: "navigation",
				onSelect: () => navigate("/campaigns"),
			},
			{
				id: "nav-agents",
				label: "Agents",
				icon: BotIcon,
				category: "navigation",
				shortcut: "⌘5",
				onSelect: () => navigate("/agents"),
			},
			{
				id: "nav-insights",
				label: "Insights",
				icon: BarChart3Icon,
				category: "navigation",
				shortcut: "⌘6",
				onSelect: () => navigate("/operations"),
			},
			{
				id: "nav-settings",
				label: "Settings",
				icon: Settings2Icon,
				category: "navigation",
				shortcut: "⌘,",
				onSelect: () => navigate("/settings/general"),
			},

			// ── Actions ─────────────────────────────────────────────────────────
			{
				id: "action-create-contact",
				label: "Create Contact",
				icon: PlusIcon,
				category: "actions",
				onSelect: () => navigate("/contacts?action=create"),
			},
			{
				id: "action-create-template",
				label: "Create Template",
				icon: PlusIcon,
				category: "actions",
				onSelect: () => navigate("/templates?action=create"),
			},
			{
				id: "action-create-campaign",
				label: "Create Campaign",
				icon: PlusIcon,
				category: "actions",
				onSelect: () => navigate("/campaigns?action=create"),
			},
			{
				id: "action-send-message",
				label: "Send Message",
				icon: SendIcon,
				category: "actions",
				onSelect: () => navigate("/inbox?action=compose"),
			},

			// ── Settings ────────────────────────────────────────────────────────
			{
				id: "settings-general",
				label: "General",
				icon: Settings2Icon,
				category: "settings",
				onSelect: () => navigate("/settings/general"),
			},
			{
				id: "settings-channels",
				label: "Channels",
				icon: WebhookIcon,
				category: "settings",
				onSelect: () => navigate("/settings/integrations/channels"),
			},
			{
				id: "settings-ai-providers",
				label: "AI Providers",
				icon: BotIcon,
				category: "settings",
				onSelect: () => navigate("/settings/integrations/ai"),
			},
			{
				id: "settings-api-keys",
				label: "API Keys",
				icon: KeyIcon,
				category: "settings",
				onSelect: () => navigate("/settings/integrations/api-keys"),
			},
			{
				id: "settings-billing",
				label: "Billing",
				icon: CreditCardIcon,
				category: "settings",
				onSelect: () => navigate("/settings/billing"),
			},
			{
				id: "settings-usage",
				label: "Usage",
				icon: BarChart3Icon,
				category: "settings",
				onSelect: () => navigate("/operations/usage"),
			},
		],
		[navigate],
	);

	return items;
}
