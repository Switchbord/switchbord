"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Label } from "@repo/design-system/components/ui/label";
import { Switch } from "@repo/design-system/components/ui/switch";
import { getMinRole, type ToolAccessRole } from "@repo/ai";
import type { AgentToolConfig } from "@repo/domain";

// ---------------------------------------------------------------------------
// Tool catalogue — derived from ASSISTANT_TOOLS + permissions map
// ---------------------------------------------------------------------------

type ToolCategory = "Messaging" | "Contacts" | "Campaigns" | "Templates" | "Journeys" | "Insights" | "Setup";

interface ToolCatalogEntry {
	toolId: string;
	name: string;
	description: string;
	minRole: ToolAccessRole;
	category: ToolCategory;
	needsApproval: boolean;
}

/**
 * Static catalogue of available tools from the Margaret tool suite.
 * This is derived from the tools in @repo/ai and their permission metadata.
 */
const TOOL_CATALOGUE: ToolCatalogEntry[] = [
	// Messaging
	{
		toolId: "sendMessage",
		name: "Send Message",
		description: "Send a one-off outbound message in a conversation. Creates a draft that requires approval before sending.",
		minRole: "operator",
		category: "Messaging",
		needsApproval: true,
	},
	{
		toolId: "sendInteractiveMessage",
		name: "Send Interactive Message",
		description: "Send an interactive WhatsApp message with quick reply buttons or a selectable list.",
		minRole: "operator",
		category: "Messaging",
		needsApproval: true,
	},
	{
		toolId: "sendMediaMessage",
		name: "Send Media Message",
		description: "Send a rich media WhatsApp message (image, video, document, or audio).",
		minRole: "operator",
		category: "Messaging",
		needsApproval: true,
	},
	{
		toolId: "draftMessage",
		name: "Draft Message",
		description: "Draft a reply for a conversation. Returns a draft for operator review.",
		minRole: "operator",
		category: "Messaging",
		needsApproval: true,
	},
	{
		toolId: "searchConversations",
		name: "Search Conversations",
		description: "Search conversations by contact name or phone number. Returns up to 10 results.",
		minRole: "viewer",
		category: "Messaging",
		needsApproval: false,
	},
	// Contacts
	{
		toolId: "getContactDetails",
		name: "Get Contact Details",
		description: "List contacts with an optional search filter.",
		minRole: "viewer",
		category: "Contacts",
		needsApproval: false,
	},
	{
		toolId: "updateContact",
		name: "Update Contact",
		description: "Update a contact's fields — name, email, phone, notes, or custom fields.",
		minRole: "operator",
		category: "Contacts",
		needsApproval: true,
	},
	{
		toolId: "tagContacts",
		name: "Tag Contacts",
		description: "Add or remove tags from one or more contacts.",
		minRole: "operator",
		category: "Contacts",
		needsApproval: true,
	},
	// Campaigns
	{
		toolId: "createCampaign",
		name: "Create Campaign",
		description: "Create a campaign draft with audience, template, and schedule. Requires approval before launching.",
		minRole: "admin",
		category: "Campaigns",
		needsApproval: true,
	},
	// Templates
	{
		toolId: "createTemplate",
		name: "Create Template",
		description: "Create a draft WhatsApp message template. Saved as draft for review and Meta approval.",
		minRole: "operator",
		category: "Templates",
		needsApproval: true,
	},
	{
		toolId: "generateTemplate",
		name: "Generate Template",
		description: "Draft a WhatsApp message template from a topic and call-to-action.",
		minRole: "admin",
		category: "Templates",
		needsApproval: true,
	},
	// Journeys
	{
		toolId: "createJourney",
		name: "Create Journey",
		description: "Create a draft multi-step automated messaging workflow (journey). Must be published before activation.",
		minRole: "admin",
		category: "Journeys",
		needsApproval: true,
	},
	// Insights
	{
		toolId: "getUsageStats",
		name: "Get Usage Stats",
		description: "Get workspace usage statistics — message volume and outbox jobs.",
		minRole: "viewer",
		category: "Insights",
		needsApproval: false,
	},
	// Setup
	{
		toolId: "openSetupGuide",
		name: "Open Setup Guide",
		description: "Show the setup checklist and next steps for getting started.",
		minRole: "viewer",
		category: "Setup",
		needsApproval: false,
	},
	{
		toolId: "explainFeature",
		name: "Explain Feature",
		description: "Explain how a Switchbord feature works. Give the feature name as input.",
		minRole: "viewer",
		category: "Setup",
		needsApproval: false,
	},
];

const CATEGORY_ORDER: ToolCategory[] = [
	"Messaging",
	"Contacts",
	"Campaigns",
	"Templates",
	"Journeys",
	"Insights",
	"Setup",
];

const ROLE_BADGE_VARIANT: Record<ToolAccessRole, "default" | "secondary" | "outline"> = {
	admin: "default",
	operator: "secondary",
	viewer: "outline",
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface AgentToolsConfigProps {
	/** Currently enabled tool IDs. */
	enabledTools: string[];
	/** Callback when the enabled tools list changes. */
	onChange: (enabledTools: string[]) => void;
}

export const AgentToolsConfig = ({
	enabledTools,
	onChange,
}: AgentToolsConfigProps) => {
	const toggleTool = (toolId: string, enabled: boolean) => {
		if (enabled) {
			onChange([...new Set([...enabledTools, toolId])]);
		} else {
			onChange(enabledTools.filter((id) => id !== toolId));
		}
	};

	const enableAll = () => {
		onChange(TOOL_CATALOGUE.map((t) => t.toolId));
	};

	const disableAll = () => {
		onChange([]);
	};

	const enabledCount = enabledTools.length;
	const totalCount = TOOL_CATALOGUE.length;

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<div className="space-y-1">
					<Label className="text-sm font-medium">Available Tools</Label>
					<p className="text-xs text-muted-foreground">
						{enabledCount} of {totalCount} tools enabled
					</p>
				</div>
				<div className="flex gap-2">
					<button
						type="button"
						onClick={enableAll}
						className="text-xs text-emerald-600 hover:text-emerald-700 font-medium"
					>
						Enable all
					</button>
					<span className="text-muted-foreground text-xs">/</span>
					<button
						type="button"
						onClick={disableAll}
						className="text-xs text-muted-foreground hover:text-foreground font-medium"
					>
						Disable all
					</button>
				</div>
			</div>

			{CATEGORY_ORDER.map((category) => {
				const tools = TOOL_CATALOGUE.filter((t) => t.category === category);
				if (tools.length === 0) return null;

				return (
					<div key={category} className="space-y-2">
						<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							{category}
						</h4>
						<div className="space-y-1">
							{tools.map((tool) => {
								const isEnabled = enabledTools.includes(tool.toolId);
								return (
									<div
										key={tool.toolId}
										className="flex items-center justify-between rounded-md border border-border/50 px-3 py-2"
									>
										<div className="min-w-0 flex-1 mr-3">
											<div className="flex items-center gap-2">
												<span className="text-sm font-medium truncate">
													{tool.name}
												</span>
												<Badge
													variant={ROLE_BADGE_VARIANT[tool.minRole]}
													className="text-[9px] px-1.5 py-0 shrink-0"
												>
													{tool.minRole}+
												</Badge>
												{tool.needsApproval && (
													<Badge
														variant="outline"
														className="text-[9px] px-1.5 py-0 shrink-0 text-amber-600 border-amber-300"
													>
														approval
													</Badge>
												)}
											</div>
											<p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
												{tool.description}
											</p>
										</div>
										<Switch
											checked={isEnabled}
											onCheckedChange={(checked) =>
												toggleTool(tool.toolId, checked)
											}
										/>
									</div>
								);
							})}
						</div>
					</div>
				);
			})}
		</div>
	);
};
