"use client";

/**
 * BORD-179: Meta ID field — wraps ConfigField with "Where to find it"
 * guidance, placeholder/format rejection, and live Meta Graph API validation.
 *
 * Used on the Channel Settings page (and wizard) for two IDs that are NOT
 * secrets (so we don't use SecretInput), but which must be real Meta IDs:
 *   - Phone Number ID   (channels.phone_number_id)
 *   - WABA ID           (channels.waba_id / business_account_id)
 */

import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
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

const validateLocally = (raw: string): string | undefined => {
	const trimmed = raw.trim();
	if (!trimmed) return "ID is required.";
	if (PLACEHOLDER_IDS.has(trimmed))
		return "Looks like a placeholder — paste the real ID from Meta Business Suite.";
	if (trimmed.startsWith("default-"))
		return "Looks like a placeholder — paste the real ID from Meta Business Suite.";
	if (trimmed.includes("{") || trimmed.includes("}"))
		return "Template placeholder detected — paste the real numeric ID.";
	if (!META_ID_PATTERN.test(trimmed))
		return "Must be a numeric Meta ID (10–20 digits).";
	return undefined;
};

interface LiveValidation {
	readonly status: "idle" | "checking" | "ok" | "error";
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
	const [open, setOpen] = useState(false);
	const [live, setLive] = useState<LiveValidation>({ status: "idle" });
	const [localError, setLocalError] = useState<string | undefined>();

	const runLiveCheck = useCallback(
		async (val: string) => {
			setLive({ status: "checking" });
			try {
				const res = await fetch("/api/settings/meta/validate-ids", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind, value: val }),
				});
				const body = (await res.json().catch(() => ({}))) as {
					ok?: boolean;
					error?: string;
					errorCode?: string;
					displayName?: string;
					phoneNumber?: string;
				};
				if (body.ok) {
					const suffix = body.phoneNumber
						? ` (${body.phoneNumber})`
						: body.displayName
							? ` — ${body.displayName}`
							: "";
					setLive({
						status: "ok",
						message: `Verified with Meta${suffix}`,
					});
				} else {
					setLive({
						status: "error",
						message: body.error ?? "validation_failed",
					});
				}
			} catch (err) {
				setLive({
					status: "error",
					message: err instanceof Error ? err.message : "validation_failed",
				});
			}
		},
		[kind],
	);

	const handleSave = useCallback(
		async (val: string) => {
			const err = validateLocally(val);
			if (err) {
				setLocalError(err);
				throw new Error(err);
			}
			setLocalError(undefined);
			await onSave(val);
			// Fire-and-forget live check — don't block the save.
			void runLiveCheck(val);
		},
		[onSave, runLiveCheck],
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
				error={localError}
				onSave={handleSave}
			/>

			{/* Live validation feedback */}
			{live.status !== "idle" && (
				<p
					className={`text-xs ${
						live.status === "ok"
							? "text-emerald-600 dark:text-emerald-400"
							: live.status === "error"
								? "text-destructive"
								: "text-muted-foreground"
					}`}
					role="status"
					data-testid={`meta-id-live-${kind}`}
				>
					{live.status === "checking" && "Checking with Meta…"}
					{live.status === "ok" && `✓ ${live.message}`}
					{live.status === "error" && `Meta rejected this ID: ${live.message}`}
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
					{open ? "Hide where-to-find" : "Where do I find this?"}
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
							Open Meta Business Suite
							<ExternalLinkIcon className="size-3" />
						</a>
					</div>
				)}
			</div>
		</div>
	);
};
