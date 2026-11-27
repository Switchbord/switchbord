"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type { SettingsOverview } from "@repo/domain";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useSettingsOverview } from "./settings-context";

const endpoint = "/api/settings/secrets";
type Signer = { maskedHint: string; revision: string };
type Phase =
	| "closed"
	| "loading"
	| "missing"
	| "workspaceChanged"
	| "unavailable"
	| Signer
	| "saving"
	| "failed";

async function readPreview(
	workspaceId: string,
	signal: AbortSignal,
): Promise<Signer | "missing" | "workspaceChanged"> {
	if (!workspaceId) return "workspaceChanged";
	const query = new URLSearchParams({ expectedWorkspaceId: workspaceId });
	const response = await fetch(`${endpoint}?${query}`, {
		cache: "no-store",
		signal,
	});
	if (response.status === 412) return "workspaceChanged";
	if (response.status !== 200) throw new Error();
	const { workspaceId: previewWorkspaceId, discoverySigner } =
		await response.json();
	if (previewWorkspaceId !== workspaceId) return "workspaceChanged";
	if (discoverySigner === null) return "missing";
	const { maskedHint, revision } = discoverySigner;
	// Never render raw error/credential text in place of a masked preview.
	if (
		typeof maskedHint !== "string" ||
		!/^••••(?:.{4})?$/.test(maskedHint) ||
		typeof revision !== "string" ||
		!/^[a-f0-9]{64}$/.test(revision)
	)
		throw new Error();
	return { maskedHint, revision };
}

// Mounted for one workspace. The ordinary secret editors never see this draft
// or revision, so neither Enter nor a failed pairing can fall back to their POST.
type PairingProps = {
	disabled: boolean;
	onTokenWrite: () => void;
};

export function PhoneDiscoveryPairing({
	signerHint,
	...props
}: PairingProps & { signerHint?: string | null }) {
	// A changed hint invalidates unfinished input, not a receipt for a completed
	// write. The caller keys this receipt by workspace; Done dismisses it.
	const [acknowledged, setAcknowledged] = useState(false);
	return (
		<PairingDialog
			key={signerHint ?? ""}
			{...props}
			acknowledged={acknowledged}
			setAcknowledged={setAcknowledged}
		/>
	);
}

function PairingDialog({
	disabled,
	onTokenWrite,
	acknowledged,
	setAcknowledged,
}: PairingProps & {
	acknowledged: boolean;
	setAcknowledged: (value: boolean) => void;
}) {
	const { overview, setOverview } = useSettingsOverview();
	const workspaceId = overview.workspace.id;
	const t = useTranslations("settings.channel");
	const [phase, setPhase] = useState<Phase>("closed");
	const [token, setToken] = useState("");
	const [confirmed, setConfirmed] = useState(false);
	const [conflict, setConflict] = useState(false);
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);

	function discardDraft() {
		setToken("");
		setConfirmed(false);
	}

	async function loadPreview() {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setPhase("loading");
		try {
			const signer = await readPreview(workspaceId, controller.signal);
			if (!controller.signal.aborted) setPhase(signer);
		} catch {
			if (!controller.signal.aborted) setPhase("unavailable");
		} finally {
			if (request.current === controller) request.current = null;
		}
	}

	function changeOpen(open: boolean) {
		if (phase === "saving" || acknowledged) return;
		discardDraft();
		setConflict(false);
		if (open) void loadPreview();
		else {
			request.current?.abort();
			setPhase("closed");
		}
	}

	const value = token.trim();
	const canConfirm =
		value.length >= 6 &&
		value.length <= 4096 &&
		!value.includes("•") &&
		!overview.developer.credentials.some(
			(credential) => credential.maskedValue === value,
		);
	const canSubmit =
		typeof phase === "object" && canConfirm && confirmed && !disabled;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!canSubmit || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setPhase("saving");
		setConflict(false);
		discardDraft();
		onTokenWrite();
		// The write can commit even if its acknowledgement is lost. Do not
		// continue crediting the previous token's validation in that case.
		setOverview((current) =>
			current.workspace.id !== workspaceId
				? current
				: {
						...current,
						developer: {
							...current.developer,
							credentials: current.developer.credentials.map((c) =>
								c.id === "meta-access-token" && c.managedBy === "workspace"
									? { ...c, validationStatus: "unknown" }
									: c,
							),
						},
					},
		);
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				cache: "no-store",
				redirect: "error",
				signal: controller.signal,
				body: JSON.stringify({
					secrets: [{ kind: "meta-access-token", value }],
					discoverySignerRevision: phase.revision,
					expectedWorkspaceId: workspaceId,
				}),
			});
			if (controller.signal.aborted) return;
			if (response.status === 412) {
				setPhase("workspaceChanged");
				return;
			}
			if (response.status === 409) {
				setConflict(true);
				void loadPreview(); // GET only. Never replay the token write.
				return;
			}
			if (response.status !== 200) throw new Error();
			const body = (await response.json()) as {
				error?: unknown;
				overview?: SettingsOverview;
			};
			if (controller.signal.aborted) return;
			const next = body.overview;
			if (
				body.error !== undefined ||
				next?.workspace?.id !== workspaceId ||
				!Array.isArray(next.onboarding?.checklist) ||
				!next.developer?.credentials?.some(
					(c) =>
						c.id === "meta-access-token" &&
						c.managedBy === "workspace" &&
						c.source === "vault" &&
						c.configured === true,
				)
			)
				throw new Error();
			setOverview((current) =>
				current.workspace.id === workspaceId
					? {
							...current,
							developer: {
								...current.developer,
								credentials: next.developer.credentials,
							},
							onboarding: next.onboarding,
						}
					: current,
			);
			setPhase("closed");
			setAcknowledged(true);
		} catch {
			if (!controller.signal.aborted) setPhase("failed");
		} finally {
			if (request.current === controller) request.current = null;
		}
	}

	return (
		<Dialog open={acknowledged || phase !== "closed"} onOpenChange={changeOpen}>
			<DialogTrigger asChild>
				<Button type="button" variant="outline" disabled={disabled}>
					{t("pairing.action")}
				</Button>
			</DialogTrigger>
			<DialogContent
				className="max-h-[90dvh] overflow-y-auto"
				showCloseButton={false}
			>
				<DialogHeader>
					<DialogTitle>{t("pairing.action")}</DialogTitle>
					<DialogDescription>{t("pairing.scope")}</DialogDescription>
				</DialogHeader>
				{acknowledged ? (
					<>
						<p role="status">{t("pairing.success")}</p>
						<DialogFooter>
							<Button type="button" onClick={() => setAcknowledged(false)}>
								{t("badges.done")}
							</Button>
						</DialogFooter>
					</>
				) : (
					<form
						onSubmit={submit}
						aria-busy={phase === "saving"}
						className="grid gap-4 text-sm"
					>
						<p>
							{t("pairing.signerHelp", {
								signerLabel: t("secrets.webhookSigningSecret.label"),
							})}
						</p>
						{conflict && phase !== "workspaceChanged" && (
							<p role="alert" className="text-destructive">
								{t("pairing.conflict")}
							</p>
						)}
						{(phase === "failed" || phase === "workspaceChanged") && (
							<p role="alert" className="text-destructive">
								{t(`pairing.${phase}`)}
							</p>
						)}
						{(phase === "loading" ||
							phase === "unavailable" ||
							phase === "missing") && (
							<p role="status">{t(`pairing.${phase}`)}</p>
						)}
						{(phase === "failed" ||
							phase === "unavailable" ||
							phase === "missing") && (
							<Button
								type="button"
								variant="outline"
								onClick={() => void loadPreview()}
							>
								{t("pairing.refresh")}
							</Button>
						)}
						{typeof phase === "object" && (
							<>
								<Label htmlFor="discovery-default-token">
									{t("pairing.token")}
								</Label>
								<Input
									id="discovery-default-token"
									type="password"
									autoComplete="new-password"
									spellCheck={false}
									value={token}
									onChange={(event) => {
										setToken(event.target.value);
										setConfirmed(false);
									}}
								/>
								<label className="flex items-start gap-2">
									<input
										type="checkbox"
										checked={confirmed}
										disabled={!canConfirm}
										onChange={(event) => setConfirmed(event.target.checked)}
									/>
									{t("pairing.confirm", { hint: phase.maskedHint })}
								</label>
							</>
						)}
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={phase === "saving"}
								onClick={() => changeOpen(false)}
							>
								{t("pairing.cancel")}
							</Button>
							<Button type="submit" disabled={!canSubmit}>
								{phase === "saving" ? t("pairing.saving") : t("pairing.save")}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
