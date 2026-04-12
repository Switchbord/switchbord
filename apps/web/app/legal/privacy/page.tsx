import type { Metadata } from "next";

export const metadata: Metadata = {
	title: "Privacy Policy | Switchbord",
	description:
		"Privacy policy for Switchbord alpha, covering data handling, retention, and security commitments.",
};

const PrivacyPage = () => (
	<main className="min-h-screen bg-background px-6 py-16 text-foreground">
		<article className="prose prose-invert mx-auto max-w-3xl">
			<h1>Privacy Policy</h1>
			<p>Last updated: April 12, 2026</p>

			<p>
				Switchbord ("we", "us", "our") provides a WhatsApp operations platform
				for teams managing customer communication. This privacy policy explains
				how we collect, use, and protect information in the alpha environment.
			</p>

			<h2>Information we process</h2>
			<ul>
				<li>Account information (name, email, authentication metadata).</li>
				<li>Workspace configuration and provider credentials.</li>
				<li>
					Message event metadata, delivery statuses, and operational logs.
				</li>
				<li>Support and feedback submissions.</li>
			</ul>

			<h2>How we use information</h2>
			<ul>
				<li>Operate, secure, and improve the platform.</li>
				<li>
					Provide inbox, webhook, automation, and analytics functionality.
				</li>
				<li>Respond to support requests and investigate incidents.</li>
				<li>Meet legal, compliance, and abuse-prevention obligations.</li>
			</ul>

			<h2>Data storage and security</h2>
			<p>
				Data is stored using managed cloud infrastructure (including Supabase,
				Vercel, and Railway in our hosted setup). We apply role-based access,
				encryption in transit, and auditing controls aligned with alpha-stage
				best practices.
			</p>

			<h2>Retention</h2>
			<p>
				We retain data only as long as needed to operate the service, comply
				with legal obligations, and resolve disputes. Workspace administrators
				can request deletion of workspace data subject to operational and legal
				requirements.
			</p>

			<h2>Third-party services</h2>
			<p>
				Switchbord integrates with third-party providers such as WhatsApp/Meta.
				Your use of those integrations is also subject to each provider's
				applicable terms and policies.
			</p>

			<h2>Contact</h2>
			<p>
				For privacy inquiries, contact{" "}
				<a href="mailto:privacy@switchbord.ai">privacy@switchbord.ai</a>.
			</p>
		</article>
	</main>
);

export default PrivacyPage;
