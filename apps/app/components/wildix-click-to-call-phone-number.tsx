"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { PhoneCallIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

export const WildixClickToCallPhoneNumber = ({
	className,
	conversationId,
	displayName,
	enabled,
	phoneNumber,
}: {
	readonly className?: string;
	readonly conversationId: string;
	readonly displayName?: string | null;
	readonly enabled: boolean;
	readonly phoneNumber: string;
}) => {
	const t = useTranslations("wildixClickToCall");
	const [pending, setPending] = useState(false);
	const normalizedPhone = phoneNumber.trim();

	const errorMessage = (error: string) => {
		switch (error) {
			case "wildix_disabled":
				return t("errors.disabled");
			case "wildix_identity_not_found":
				return t("errors.identityNotFound");
			case "wildix_identity_ambiguous":
				return t("errors.identityAmbiguous");
			case "wildix_auth_failed":
				return t("errors.authFailed");
			case "wildix_timeout":
				return t("errors.timeout");
			default:
				return t("errors.fallback");
		}
	};

	if (!enabled || !normalizedPhone) {
		return <span className={className}>{phoneNumber}</span>;
	}

	const startCall = async () => {
		if (pending) return;
		setPending(true);
		try {
			const response = await fetch("/api/integrations/wildix/calls/originate", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					conversationId,
					destination: normalizedPhone,
					displayName: displayName?.trim() || undefined,
				}),
			});
			const body = (await response.json().catch(() => ({}))) as {
				readonly error?: string;
				readonly message?: string;
				readonly ok?: boolean;
			};
			if (!response.ok || body.ok !== true) {
				throw new Error(body.error ?? "wildix_error");
			}
			toast.success(t("started"));
		} catch (caught) {
			const message =
				caught instanceof Error
					? errorMessage(caught.message)
					: errorMessage("");
			toast.error(message);
		} finally {
			setPending(false);
		}
	};

	return (
		<Button
			aria-busy={pending}
			aria-label={t("aria.call", { phone: normalizedPhone })}
			className={className}
			disabled={pending}
			onClick={startCall}
			size="sm"
			type="button"
			variant="ghost"
		>
			<PhoneCallIcon className="size-3.5 text-emerald-600" />
			<span>{phoneNumber}</span>
			{pending ? <span className="sr-only">{t("starting")}</span> : null}
		</Button>
	);
};
