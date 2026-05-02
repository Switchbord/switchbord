import type { Metadata } from "next";
import { createMetadata } from "@repo/seo/metadata";
import { getTranslations } from "next-intl/server";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("legal.privacy.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/legal/privacy",
	});
};

const sections = [
	{ id: "intro", kind: "paragraph" },
	{
		id: "information",
		kind: "list",
		items: ["account", "workspace", "messages", "support"],
	},
	{
		id: "use",
		kind: "list",
		items: ["operate", "functionality", "support", "legal"],
	},
	{ id: "storage", kind: "paragraph" },
	{ id: "retention", kind: "paragraph" },
	{ id: "thirdParty", kind: "paragraph" },
] as const;

const PrivacyPage = async () => {
	const t = await getTranslations("legal.privacy");

	return (
		<main className="min-h-screen bg-background px-6 py-16 text-foreground">
			<article className="prose prose-invert mx-auto max-w-3xl">
				<h1>{t("title")}</h1>
				<p>{t("lastUpdated")}</p>
				<p className="text-sm text-muted-foreground">
					{t("translationNotice")}
				</p>

				{sections.map((section) => (
					<section key={section.id}>
						{section.id !== "intro" && (
							<h2>{t(`sections.${section.id}.heading`)}</h2>
						)}
						{section.kind === "paragraph" ? (
							<p>{t(`sections.${section.id}.text`)}</p>
						) : (
							<ul>
								{section.items.map((item) => (
									<li key={item}>
										{t(`sections.${section.id}.items.${item}`)}
									</li>
								))}
							</ul>
						)}
					</section>
				))}

				<h2>{t("contact.heading")}</h2>
				<p>
					{t("contact.text")}{" "}
					<a href="mailto:privacy@switchbord.ai">privacy@switchbord.ai</a>.
				</p>
			</article>
		</main>
	);
};

export default PrivacyPage;
