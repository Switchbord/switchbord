"use client";

/**
 * BORD-179: Meta ID field — wraps ConfigField with "Where to find it"
 * guidance, placeholder/format rejection, and Meta Graph API validation.
 *
 * Used on the Channel Settings page (and wizard) for two IDs that are NOT
 * secrets (so we don't use SecretInput), but which must be real Meta IDs:
 *   - Phone Number ID   (channels.phone_number_id)
 *   - WABA ID           (channels.waba_id / business_account_id)
 *
 * The ID is checked with Meta BEFORE it is saved: the workspace's own token
 * must list the phone number under the channel's WABA (or read the WABA).
 * A failed check, or a save refused because another workspace owns the
 * number, is shown under the field and nothing is saved. The save route
 * repeats the check server-side.
 */

import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { ConfigField } from "./config-field";

interface MetaIdFieldProps {
	readonly id: string;
	readonly kind: "phoneNumberId" | "wabaId";
	readonly label: string;
	readonly description: string;
	readonly value: string;
	readonly maskedValue?: string;
	readonly isConfigured: boolean;
	readonly placeholder: string;
	/**
	 * External URL to the exact page in Meta Business Suite where the ID
	 * lives. Rendered as an arrow link in the "Where to find it" panel.
	 */
	readonly externalUrl: string;
	readonly findSteps: ReadonlyArray<string>;
	readonly onSave: (value: string) => Promise<unknown>;
}

const META_ID_PATTERN = /^\d{10,20}$/;

const PLACEHOLDER_IDS = new Set([
	"12345",
	"123456123",
	"123456789012345",
	"default-phone",
	"pnid-live-1",
	"waba-1",
	"waba-default",
	"waba-test-live",
	"0",
]);

type LocalErrorCode = "required" | "placeholder" | "template" | "format";

const validateLocally = (raw: string): LocalErrorCode | undefined => {
	const trimmed = raw.trim();
	if (!trimmed) return "required";
	if (PLACEHOLDER_IDS.has(trimmed) || trimmed.startsWith("default-"))
		return "placeholder";
	if (trimmed.includes("{") || trimmed.includes("}")) return "template";
	if (!META_ID_PATTERN.test(trimmed)) return "format";
	return undefined;
};

/** Codes from the validate and save routes that have their own message. */
const KNOWN_ERRORS = new Set([
	"missing_access_token",
	"waba_id_required",
	"waba_not_accessible",
	"phone_number_not_in_waba",
	"meta_verification_failed",
	"placeholder_or_invalid_id",
	"phone_number_claimed",
	"workspace_channel_routing_conflict",
	"phone_number_ownership_unverified",
]);

type Verdict =
	| { readonly ok: true; readonly detail?: string }
	| { readonly ok: false; readonly code: string };

interface LiveValidation {
	readonly status: "idle" | "checking" | "ok";
	readonly message?: string;
}

export const MetaIdField = ({
	id,
	kind,
	label,
	description,
	value,
	maskedValue,
	isConfigured,
	placeholder,
	externalUrl,
	findSteps,
	onSave,
}: MetaIdFieldProps) => {
	const t = useTranslations("settings.channel.identity.metaId");
	const [open, setOpen] = useState(false);
	const [live, setLive] = useState<LiveValidation>({ status: "idle" });

	const describe = useCallback(
		(code: string) =>
			KNOWN_ERRORS.has(code)
				? t(`errors.${code}` as "errors.phone_number_claimed")
				: t("errors.unknown", { code }),
		[t],
	);

	const checkWithMeta = useCallback(
		async (val: string): Promise<Verdict> => {
			try {
				const res = await fetch("/api/settings/meta/validate-ids", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind, value: val }),
				});
				const body = (await res.json().catch(() => ({}))) as {
					ok?: boolean;
					error?: string;
					displayName?: string;
					phoneNumber?: string;
				};
				if (res.ok && body.ok) {
					return { ok: true, detail: body.phoneNumber ?? body.displayName };
				}
				return { ok: false, code: body.error ?? "meta_verification_failed" };
			} catch {
				return { ok: false, code: "meta_verification_failed" };
			}
		},
		[kind],
	);

	// Errors are thrown: ConfigField shows the message under the input.
	const handleSave = useCallback(
		async (raw: string) => {
			const val = raw.trim();
			const localError = validateLocally(val);
			if (localError) {
				throw new Error(t(`errors.${localError}`));
			}

			// Validate BEFORE saving: never persist an ID Meta did not confirm
			// for this workspace's own credentials.
			setLive({ status: "checking" });
			const verdict = await checkWithMeta(val);
			if (!verdict.ok) {
				setLive({ status: "idle" });
				throw new Error(describe(verdict.code));
			}

			try {
				await onSave(val);
			} catch (error) {
				setLive({ status: "idle" });
				throw new Error(
					describe(error instanceof Error ? error.message : "save_failed"),
				);
			}
			setLive({
				status: "ok",
				message: verdict.detail
					? t("verifiedWith", { detail: verdict.detail })
					: t("verified"),
			});
		},
		[checkWithMeta, describe, onSave, t],
	);

	return (
		<div className="space-y-2">
			<ConfigField
				id={id}
				label={label}
				description={description}
				value={value}
				maskedValue={maskedValue}
				isConfigured={isConfigured}
				placeholder={placeholder}
				onSave={handleSave}
			/>

			{/* Meta validation feedback (failures are shown by ConfigField) */}
			{live.status !== "idle" && (
				<p
					className={`text-xs ${
						live.status === "ok"
							? "text-emerald-600 dark:text-emerald-400"
							: "text-muted-foreground"
					}`}
					role="status"
					data-testid={`meta-id-live-${kind}`}
				>
					{live.status === "checking" && t("checking")}
					{live.status === "ok" && `✓ ${live.message}`}
				</p>
			)}

			{/* "Where to find it" collapsible */}
			<div>
				<button
					type="button"
					onClick={() => setOpen((prev) => !prev)}
					className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
					aria-expanded={open}
				>
					<ChevronRightIcon
						className={`size-3 transition-transform ${open ? "rotate-90" : ""}`}
					/>
					{open ? t("hideWhereToFind") : t("whereToFind")}
				</button>
				{open && (
					<div className="mt-2 rounded-md border bg-muted/40 p-3 text-xs space-y-2">
						<ol className="list-decimal space-y-1 pl-4">
							{findSteps.map((step) => (
								<li key={step}>{step}</li>
							))}
						</ol>
						<a
							href={externalUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline"
						>
							{t("openBusinessSuite")}
							<ExternalLinkIcon className="size-3" />
						</a>
					</div>
				)}
			</div>
		</div>
	);
};
