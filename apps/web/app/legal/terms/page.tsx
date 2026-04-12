import type { Metadata } from "next";

export const metadata: Metadata = {
	title: "Terms of Service | Switchbord",
	description:
		"Terms of service governing use of the Switchbord alpha platform.",
};

const TermsPage = () => (
	<main className="min-h-screen bg-background px-6 py-16 text-foreground">
		<article className="prose prose-invert mx-auto max-w-3xl">
			<h1>Terms of Service</h1>
			<p>Last updated: April 12, 2026</p>

			<p>
				These Terms of Service ("Terms") govern your access to and use of
				Switchbord. By accessing or using the service, you agree to these Terms.
			</p>

			<h2>1. Alpha service notice</h2>
			<p>
				Switchbord is currently offered in alpha. Features may change, be
				deprecated, or be temporarily unavailable. You agree to evaluate the
				service with that understanding.
			</p>

			<h2>2. Accounts and workspace responsibility</h2>
			<p>
				You are responsible for maintaining the security of your account and for
				all activity within your workspace, including provider credentials and
				message content submitted through integrations.
			</p>

			<h2>3. Acceptable use</h2>
			<ul>
				<li>
					Do not violate applicable law, regulation, or third-party rights.
				</li>
				<li>Do not transmit unlawful, abusive, or fraudulent content.</li>
				<li>Do not attempt to disrupt or compromise platform security.</li>
				<li>
					Comply with WhatsApp/Meta platform policies when sending messages.
				</li>
			</ul>

			<h2>4. Open-source and hosted usage</h2>
			<p>
				Switchbord includes open-source components licensed under AGPLv3.
				Self-hosted deployments and hosted usage are both supported; additional
				commercial terms may apply for managed offerings in future releases.
			</p>

			<h2>5. Warranty disclaimer</h2>
			<p>
				The service is provided "as is" and "as available" without warranties of
				any kind, to the maximum extent permitted by law.
			</p>

			<h2>6. Limitation of liability</h2>
			<p>
				To the fullest extent permitted by law, Switchbord is not liable for
				indirect, incidental, special, consequential, or punitive damages.
			</p>

			<h2>7. Contact</h2>
			<p>
				Questions about these Terms can be sent to{" "}
				<a href="mailto:legal@switchbord.ai">legal@switchbord.ai</a>.
			</p>
		</article>
	</main>
);

export default TermsPage;
