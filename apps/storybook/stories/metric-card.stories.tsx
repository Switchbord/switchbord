import { MetricCard } from "@repo/design-system/components/whatsapp/metric-card";
import type { Meta, StoryObj } from "@storybook/react";
import { MessageSquareIcon } from "lucide-react";

const meta = {
	title: "WhatsApp/MetricCard",
	component: MetricCard,
	args: {
		title: "Open Conversations",
		value: "128",
		detail: "12 escalated, 5 blocked by template rules.",
		icon: <MessageSquareIcon className="size-4" />,
	},
} satisfies Meta<typeof MetricCard>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
