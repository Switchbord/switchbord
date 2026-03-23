import { ServiceWindowBadge } from "@repo/design-system/components/whatsapp/service-window-badge";
import type { Meta, StoryObj } from "@storybook/react";

const meta = {
	title: "WhatsApp/ServiceWindowBadge",
	component: ServiceWindowBadge,
	args: {
		state: "open",
	},
} satisfies Meta<typeof ServiceWindowBadge>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Open: Story = {};

export const TemplateOnly: Story = {
	args: {
		state: "template_only",
	},
};
