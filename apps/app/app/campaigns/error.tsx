"use client";

import { Button } from "@repo/design-system/components/ui/button";
import type { ErrorInfo } from "next/error";
import { useTranslations } from "next-intl";
import { useTransition } from "react";

export default function CampaignsError({ retry }: ErrorInfo) {
	const t = useTranslations("campaignsNavigation");
	const [pending, startTransition] = useTransition();

	return (
		<main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
			<p className="text-sm text-foreground" role="alert">
				{t("loadFailed")}
			</p>
			<Button
				type="button"
				variant="outline"
				disabled={pending}
				onClick={() => startTransition(retry)}
			>
				{pending ? t("loading") : t("retry")}
			</Button>
		</main>
	);
}
