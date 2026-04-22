import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Hr,
	Html,
	Text,
} from "@react-email/components";

export interface InviteEmailProps {
	workspaceName: string;
	inviterName: string;
	inviteUrl: string;
}

const bodyStyle = {
	backgroundColor: "#f8fafc", // slate-50
	fontFamily:
		'-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
	margin: 0,
	padding: 0,
};

const containerStyle = {
	backgroundColor: "#ffffff",
	borderRadius: "8px",
	margin: "40px auto",
	maxWidth: "560px",
	padding: "40px 32px",
};

const headingStyle = {
	color: "#0f172a", // slate-900
	fontSize: "24px",
	fontWeight: 600,
	lineHeight: "32px",
	margin: "0 0 16px 0",
};

const textStyle = {
	color: "#334155", // slate-700
	fontSize: "16px",
	lineHeight: "24px",
	margin: "0 0 16px 0",
};

const buttonStyle = {
	backgroundColor: "#0f172a", // slate-900 — primary CTA
	borderRadius: "6px",
	color: "#ffffff",
	display: "inline-block",
	fontSize: "15px",
	fontWeight: 600,
	padding: "12px 24px",
	textDecoration: "none",
};

const hrStyle = {
	borderColor: "#e2e8f0", // slate-200
	margin: "32px 0",
};

const footerStyle = {
	color: "#64748b", // slate-500
	fontSize: "13px",
	lineHeight: "20px",
	margin: 0,
};

export const InviteEmail = ({
	workspaceName,
	inviterName,
	inviteUrl,
}: InviteEmailProps) => (
	<Html>
		<Head />
		<Body style={bodyStyle}>
			<Container style={containerStyle}>
				<Heading style={headingStyle}>
					You've been invited to {workspaceName}
				</Heading>
				<Text style={textStyle}>
					{inviterName} has invited you to collaborate in the{" "}
					<strong>{workspaceName}</strong> workspace on Switchbord.
				</Text>
				<Text style={textStyle}>
					Click the button below to accept the invitation and get started.
				</Text>
				<Button href={inviteUrl} style={buttonStyle}>
					Accept invitation
				</Button>
				<Hr style={hrStyle} />
				<Text style={footerStyle}>
					If the button doesn't work, copy and paste this link into your
					browser:
					<br />
					{inviteUrl}
				</Text>
				<Text style={footerStyle}>
					If you weren't expecting this invitation, you can safely ignore this
					email.
				</Text>
			</Container>
		</Body>
	</Html>
);

InviteEmail.PreviewProps = {
	workspaceName: "Acme Ops",
	inviterName: "Jane Smith",
	inviteUrl: "https://app.switchbord.ai/invite/example-token",
} satisfies InviteEmailProps;

export default InviteEmail;
