import { Spinner } from "@repo/design-system/components/ui/spinner";
import { useTranslations } from "next-intl";

export default function CampaignsLoading() {
	const t = useTranslations("campaignsNavigation");

	return (
		<main className="flex min-h-dvh items-center justify-center p-6">
			<div
				className="flex items-center gap-2 text-sm text-muted-foreground"
				role="status"
			>
				<Spinner aria-hidden="true" className="motion-reduce:animate-none" />
				{t("loading")}
			</div>
		</main>
	);
}
