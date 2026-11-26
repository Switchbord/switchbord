"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { FieldInfoTooltip } from "@repo/design-system/components/ui/field-info-tooltip";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import {
	CheckCircle2Icon,
	EyeIcon,
	EyeOffIcon,
	Loader2Icon,
	SparklesIcon,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";

interface ConfigFieldProps {
	id: string;
	label: string;
	description: string;
	tooltip?: string;
	value: string;
	maskedValue?: string;
	isSecret?: boolean;
	isConfigured?: boolean;
	isSaving?: boolean;
	isGenerating?: boolean;
	canGenerate?: boolean;
	error?: string;
	successMessage?: string;
	placeholder?: string;
	/** Resolve after persistence; reject if the update was not accepted. */
	onSave: (value: string) => Promise<unknown>;
	onGenerate?: () => Promise<string | undefined>;
}

export const ConfigField = ({
	id,
	label,
	description,
	tooltip,
	value,
	maskedValue,
	isSecret = false,
	isConfigured = false,
	isSaving = false,
	isGenerating = false,
	canGenerate = false,
	error,
	successMessage,
	placeholder,
	onSave,
	onGenerate,
}: ConfigFieldProps) => {
	const [draft, setDraft] = useState(isSecret ? "" : value);
	const [revealed, setRevealed] = useState(false);
	const [generatedAndSaved, setGeneratedAndSaved] = useState(false);
	const [localSaving, setLocalSaving] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [localError, setLocalError] = useState<string>();
	const [localSuccess, setLocalSuccess] = useState<string>();
	const inputRef = useRef<HTMLInputElement>(null);
	const isDirty = !generatedAndSaved && draft !== (isSecret ? "" : value);
	const saving = isSaving || localSaving;
	const busy = saving || generating || isGenerating;

	const handleValueChange = useCallback((newVal: string) => {
		setDraft(newVal);
		if (!newVal) setRevealed(false);
		setGeneratedAndSaved(false);
		setLocalError(undefined);
		setLocalSuccess(undefined);
	}, []);

	const handleSave = useCallback(async () => {
		const trimmed = draft.trim();
		if (!trimmed) return;
		setLocalSaving(true);
		setLocalError(undefined);
		setLocalSuccess(undefined);
		try {
			await onSave(trimmed);
			if (isSecret) {
				setDraft("");
				setRevealed(false);
			}
			setLocalSuccess("Saved");
			// Clear the success message after 3 seconds
			setTimeout(() => setLocalSuccess(undefined), 3000);
		} catch (err) {
			const msg =
				err instanceof Error ? err.message : "Failed to save. Try again.";
			setLocalError(msg);
		} finally {
			setLocalSaving(false);
		}
	}, [draft, isSecret, onSave]);

	const handleGenerate = useCallback(async () => {
		if (!onGenerate) return;
		setGenerating(true);
		setLocalError(undefined);
		setLocalSuccess(undefined);
		try {
			const generated = await onGenerate();
			if (generated) {
				setDraft(generated);
				setRevealed(false);
				setGeneratedAndSaved(true);
				setLocalSuccess("Generated & saved");
				setTimeout(() => setLocalSuccess(undefined), 3000);
			}
		} catch (err) {
			const msg =
				err instanceof Error ? err.message : "Failed to generate. Try again.";
			setLocalError(msg);
		} finally {
			setGenerating(false);
		}
	}, [onGenerate]);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (e.key === "Enter" && isDirty && draft.trim()) {
				e.preventDefault();
				void handleSave();
			}
		},
		[isDirty, draft, handleSave],
	);

	const inputHint =
		isSecret && isConfigured ? maskedValue || "••••••••" : placeholder;

	const statusMessage = localError ? (
		<span className="text-destructive">{localError}</span>
	) : localSuccess ? (
		<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
			<CheckCircle2Icon className="size-3" />
			{localSuccess}
		</span>
	) : error ? (
		<span className="text-destructive">{error}</span>
	) : successMessage && !(isSecret && isDirty) ? (
		<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
			<CheckCircle2Icon className="size-3" />
			{successMessage}
		</span>
	) : null;

	return (
		<div className="space-y-1.5">
			<div>
				<label htmlFor={id} className="text-sm font-medium leading-none">
					{label}
					{tooltip ? (
						<span className="ml-1.5 inline-flex align-middle">
							<FieldInfoTooltip>{tooltip}</FieldInfoTooltip>
						</span>
					) : null}
				</label>
				<p className="text-sm text-muted-foreground mt-0.5 break-words">
					{description}
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative flex-1 min-w-0">
					<Input
						ref={inputRef}
						id={id}
						type={isSecret && !revealed ? "password" : "text"}
						autoComplete={isSecret ? "new-password" : undefined}
						value={draft}
						onChange={(e) => handleValueChange(e.target.value)}
						onKeyDown={handleKeyDown}
						placeholder={inputHint}
						disabled={busy}
						className={isSecret && !revealed && isConfigured ? "font-mono" : ""}
					/>
				</div>
				{isSecret && draft.length > 0 && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								onClick={() => setRevealed((prev) => !prev)}
								aria-label={revealed ? "Hide value" : "Reveal value"}
							>
								{revealed ? (
									<EyeOffIcon className="size-4" />
								) : (
									<EyeIcon className="size-4" />
								)}
							</Button>
						</TooltipTrigger>
						<TooltipContent side="top">
							{revealed ? "Hide" : "Reveal"}
						</TooltipContent>
					</Tooltip>
				)}
				{canGenerate && onGenerate && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => void handleGenerate()}
								aria-label="Generate token"
							>
								{generating ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : (
									<SparklesIcon className="size-3.5" />
								)}
								{generating ? "Generating…" : "Generate"}
							</Button>
						</TooltipTrigger>
						<TooltipContent side="top">
							Auto-generate a secure random token
						</TooltipContent>
					</Tooltip>
				)}
				<Button
					type="button"
					variant={isDirty ? "default" : "secondary"}
					size="sm"
					disabled={busy || !isDirty || !draft.trim()}
					onClick={() => void handleSave()}
				>
					{saving ? (
						<>
							<Loader2Icon className="size-3.5 animate-spin" />
							Saving…
						</>
					) : (
						"Save"
					)}
				</Button>
			</div>
			{statusMessage && <p className="text-sm">{statusMessage}</p>}
		</div>
	);
};
