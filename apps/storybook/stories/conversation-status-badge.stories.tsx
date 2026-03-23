import { ConversationStatusBadge } from "@repo/design-system/components/whatsapp/conversation-status-badge";
import type { Meta, StoryObj } from "@storybook/react";

const meta = {
	title: "WhatsApp/ConversationStatusBadge",
	component: ConversationStatusBadge,
	args: {
		status: "open",
	},
} satisfies Meta<typeof ConversationStatusBadge>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Open: Story = {};

export const TemplateRequired: Story = {
	args: {
		status: "needs_template",
	},
};
