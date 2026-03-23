import { ContactDrawer } from "@repo/design-system/components/ui/contact-drawer";
import { ConversationDetail } from "@repo/design-system/components/ui/conversation-detail";
import { ConversationList } from "@repo/design-system/components/ui/conversation-list";
import { TemplateSendPanel } from "@repo/design-system/components/ui/template-send-panel";
import { WhatsAppDashboard } from "@repo/design-system/components/ui/whatsapp-dashboard";
import type {
	WhatsAppConversation,
	WhatsAppTemplate,
} from "@repo/design-system/components/ui/whatsapp-types";
import type { Meta, StoryObj } from "@storybook/react";

const conversations: WhatsAppConversation[] = [
	{
		id: "conv-a",
		contactName: "Ava Callahan",
		phone: "+15551230001",
		status: "open",
		unread: 2,
		lastMessage: "Thanks, I’ll wait for the payment link.",
		lastActivity: "now",
		tags: ["VIP", "Payments"],
		messages: [
			{
				id: "msg-1",
				body: "Please send me the latest invoice.",
				direction: "inbound",
				status: "read",
				timestamp: "09:21",
			},
			{
				id: "msg-2",
				body: "Invoice is on its way now.",
				direction: "outbound",
				status: "delivered",
				timestamp: "09:23",
			},
		],
	},
	{
		id: "conv-b",
		contactName: "Rey Carter",
		phone: "+15551230002",
		status: "waiting",
		unread: 0,
		lastMessage: "I’m still stuck at checkout.",
		lastActivity: "2m ago",
		tags: ["Support"],
		messages: [
			{
				id: "msg-3",
				body: "What happened when you submitted?",
				direction: "outbound",
				status: "sent",
				timestamp: "09:15",
			},
			{
				id: "msg-4",
				body: "The payment stage crashed.",
				direction: "inbound",
				status: "read",
				timestamp: "09:16",
			},
		],
	},
];

const templates: WhatsAppTemplate[] = [
	{
		id: "tpl-001",
		name: "Reorder Reminder",
		language: "en-US",
		preview: "Hi {{1}}, your items are ready. Claim discount.",
		components: ["header", "body", "button"],
		enabled: true,
	},
	{
		id: "tpl-002",
		name: "Cart Recovery",
		language: "pt-BR",
		preview: "Olá {{1}}, finalize seu pedido com 10% off.",
		components: ["body", "button"],
		enabled: true,
	},
];

type TemplateStoryProps = {
	selectedConversationId: string;
};

const InboxShellPreview = ({ selectedConversationId }: TemplateStoryProps) => {
	const activeConversation = conversations.find(
		(conversation) => conversation.id === selectedConversationId,
	);

	return (
		<WhatsAppDashboard
			header={<p className="text-sm text-slate-200">Storybook preview</p>}
			sidebar={
				<ConversationList
					conversations={conversations}
					selectedId={selectedConversationId}
					onSelect={() => undefined}
					searchValue=""
					onSearch={() => undefined}
				/>
			}
			main={
				<ConversationDetail
					conversation={activeConversation ?? null}
					onOpenContact={() => undefined}
					onSendTemplate={() => undefined}
				/>
			}
			contactPanel={<ContactDrawer conversation={activeConversation ?? null} />}
			statusBar={
				<TemplateSendPanel
					templates={templates}
					selectedId={templates[0]?.id ?? null}
					onSelect={() => undefined}
				/>
			}
		/>
	);
};

const meta = {
	title: "WhatsApp/Inbox Shell",
	component: InboxShellPreview,
	args: {
		selectedConversationId: conversations[0]?.id ?? "conv-a",
	},
} satisfies Meta<typeof InboxShellPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
