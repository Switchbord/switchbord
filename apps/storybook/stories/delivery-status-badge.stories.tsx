import { DeliveryStatusBadge } from "@repo/design-system/components/whatsapp/delivery-status-badge";
import type { Meta, StoryObj } from "@storybook/react";

const meta = {
	title: "WhatsApp/DeliveryStatusBadge",
	component: DeliveryStatusBadge,
	args: {
		status: "delivered",
	},
} satisfies Meta<typeof DeliveryStatusBadge>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Delivered: Story = {};

export const Failed: Story = {
	args: {
		status: "failed",
	},
};
