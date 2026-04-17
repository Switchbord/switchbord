import type { Meta, StoryObj } from "@storybook/react";
// Relative import: the component lives in apps/app and pulls only lucide-react
// + @repo/whatsapp (both available to the storybook app).
import { WhatsAppTemplatePreview } from "../../app/components/whatsapp-template-preview";

const meta = {
	title: "WhatsApp/TemplatePreview",
	component: WhatsAppTemplatePreview,
	parameters: { layout: "centered" },
} satisfies Meta<typeof WhatsAppTemplatePreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const TextOnly: Story = {
	args: {
		contactName: "Acme Co",
		components: [
			{
				type: "BODY",
				text: "Hi *{{1}}*, your order has _shipped_! Track it with code `{{2}}`.",
			},
			{ type: "FOOTER", text: "Reply STOP to opt out." },
		],
		sampleValues: { "1": "Ana", "2": "1Z999AA10123456784" },
	},
};

export const ImageHeader: Story = {
	args: {
		contactName: "Shop",
		components: [
			{ type: "HEADER", format: "IMAGE" },
			{
				type: "BODY",
				text: "Your receipt is attached. Total *£42.50*.",
			},
		],
	},
};

export const FullWithButtons: Story = {
	args: {
		contactName: "Switchbord",
		components: [
			{ type: "HEADER", format: "TEXT", text: "Order shipped 📦" },
			{
				type: "BODY",
				text: "Hi {{1}}, your order *{{2}}* is on the way. Tap below to track or get help.",
			},
			{ type: "FOOTER", text: "Powered by Switchbord" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Track order" },
					{ type: "QUICK_REPLY", text: "Need help" },
					{
						type: "URL",
						text: "Open site",
						url: "https://switchbord.com/{{1}}",
					},
					{ type: "PHONE_NUMBER", text: "Call us", phone_number: "+447700" },
				],
			},
		],
		sampleValues: { "1": "Ana", "2": "#A-10452" },
	},
};

export const FlowButton: Story = {
	args: {
		contactName: "Dental Office",
		components: [
			{ type: "HEADER", format: "TEXT", text: "Book your appointment" },
			{
				type: "BODY",
				text: "Tap below to pick a time that works for you, {{1}}.",
			},
			{
				type: "BUTTONS",
				buttons: [
					{ type: "FLOW", text: "Book appointment", flow_action: "navigate" },
				],
			},
		],
		sampleValues: { "1": "Ana" },
	},
};

export const AuthenticationOTP: Story = {
	args: {
		contactName: "Switchbord",
		components: [
			{
				type: "BODY",
				text: "*{{1}}* is your verification code. For your security, do not share this code.",
			},
			{
				type: "FOOTER",
				text: "This code expires in 10 minutes.",
			},
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "OTP",
						otp_type: "COPY_CODE",
						text: "Copy code",
						autofill_text: "Copy code",
					},
				],
			},
		],
		sampleValues: { "1": "483920" },
	},
};
