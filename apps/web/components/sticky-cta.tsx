"use client";

import { Button } from "@repo/design-system/components/ui/button";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

export function StickyCta() {
	const t = useTranslations("cta.sticky");
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		const hero = document.getElementById("hero");
		if (!hero) return;
		const io = new IntersectionObserver(
			([entry]) => setVisible(!entry.isIntersecting),
			{ threshold: 0 },
		);
		io.observe(hero);
		return () => io.disconnect();
	}, []);

	if (!visible) return null;

	return (
		<div className="fixed inset-x-4 bottom-4 z-50 flex items-center gap-3 rounded-full border border-border bg-card px-5 py-2.5 shadow-lg animate-in slide-in-from-bottom-4 duration-300 md:inset-x-auto md:bottom-6 md:left-auto md:right-6">
			<span className="hidden text-sm font-medium sm:inline">
				{t("prompt")}
			</span>
			<Button size="sm" asChild>
				<Link href="https://app.switchbord.ai/sign-up">{t("button")}</Link>
			</Button>
		</div>
	);
}
