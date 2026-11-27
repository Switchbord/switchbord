"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import {
	type KnownPhoneMatch,
	type KnownPhoneTarget,
	matchKnownPhone,
	validKnownPhoneInput,
} from "@repo/whatsapp/known-phone";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { usePhoneProofRecovery } from "./use-phone-proof-recovery";

type Outcome =
	| KnownPhoneMatch
	| "access"
	| "waba_unavailable"
	| "missing_token"
	| "token_rejected"
	| "access_denied"
	| "app_proof";

const readFailure = (status: number, code: unknown): Outcome => {
	if (status === 401 || status === 403) return "access";
	switch (code) {
		case "invalid_waba_id":
			return "invalid_input";
		case "meta_access_token_missing":
			return "missing_token";
		case "meta_phone_token_rejected":
			return "token_rejected";
		case "meta_phone_app_proof":
			return "app_proof";
		case "meta_phone_access_denied":
			return "access_denied";
		case "waba_not_found":
		case "meta_phone_waba_unavailable":
			return "waba_unavailable";
		default:
			return "incomplete";
	}
};

const KnownPhoneForm = () => {
	const t = useTranslations("welcome.knownPhone");
	const errors = useTranslations("welcome.errors");
	const proofRecovery = usePhoneProofRecovery();
	const id = useId();
	const [target, setTarget] = useState<KnownPhoneTarget>({
		wabaId: "",
		phoneId: "",
		expectedNumber: "",
	});
	const [result, setResult] = useState<Outcome | "checking" | null>(null);
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), []);

	const edit = (key: keyof KnownPhoneTarget, value: string) => {
		pending.current?.abort();
		pending.current = null;
		setResult(null);
		setTarget((prev) => ({ ...prev, [key]: value }));
	};

	const verify = async (event: FormEvent) => {
		event.preventDefault();
		if (pending.current) return;
		if (!validKnownPhoneInput(target)) {
			setResult("invalid_input");
			return;
		}
		const controller = new AbortController();
		pending.current = controller;
		setResult("checking");
		let outcome: Outcome = "incomplete";
		try {
			const res = await fetch(
				`/api/welcome/phones?wabaId=${encodeURIComponent(target.wabaId)}&view=identity`,
				{
					method: "GET",
					cache: "no-store",
					credentials: "same-origin",
					redirect: "error",
					signal: controller.signal,
				},
			);
			const body: unknown = await res.json().catch(() => null);
			const error =
				body && typeof body === "object" && "error" in body
					? body.error
					: undefined;
			if (res.status !== 200 || error !== undefined) {
				outcome = readFailure(res.status, error);
			} else if (
				body &&
				typeof body === "object" &&
				Object.keys(body).every((key) => key === "wabaId" || key === "phones")
			) {
				// Accept only the complete discovery envelope, not a partial page with rows.
				outcome = matchKnownPhone(target, body);
			}
		} catch {
			// Network failures aren't evidence for or against the operator's number.
		}
		// Even a transport/body reader that ignores abort cannot publish an old result.
		if (!controller.signal.aborted) {
			pending.current = null;
			setResult(outcome);
		}
	};

	return (
		<form onSubmit={verify} autoComplete="off" className="mt-4 grid gap-3">
			{(["wabaId", "phoneId", "expectedNumber"] as const).map((key) => (
				<label
					key={key}
					htmlFor={`${id}-${key}`}
					className="grid gap-1 text-sm font-medium"
				>
					{t(key)}
					<Input
						id={`${id}-${key}`}
						type={key === "expectedNumber" ? "tel" : "text"}
						inputMode={key === "expectedNumber" ? "tel" : "numeric"}
						value={target[key]}
						onChange={(event) => edit(key, event.target.value)}
					/>
				</label>
			))}
			<Button
				type="submit"
				variant="outline"
				className="justify-self-start"
				disabled={result === "checking"}
			>
				{t("verify")}
			</Button>
			<output className="whitespace-pre-line text-sm empty:hidden">
				{result === "access_denied"
					? errors("phoneAccessDenied")
					: result === "app_proof"
						? proofRecovery
						: result && t(result)}
			</output>
		</form>
	);
};

export const KnownPhoneCheck = () => {
	const t = useTranslations("welcome.knownPhone");
	const [open, setOpen] = useState(false);
	const regionId = useId();
	return (
		<div className="rounded-lg border bg-card p-4">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={regionId}
				className="flex items-center gap-2 text-start text-sm font-semibold"
				onClick={() => setOpen(!open)}
			>
				<ChevronRight
					aria-hidden="true"
					className={`size-4 ${open ? "rotate-90" : ""}`}
				/>
				{t("title")}
			</button>
			<p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
			<div id={regionId}>{open && <KnownPhoneForm />}</div>
		</div>
	);
};
