"use client";

import { Button } from "@repo/design-system/components/ui/button";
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
} from "lucide-react";
import { useCallback, useRef, useState } from "react";

interface ConfigFieldProps {
	id: string;
	label: string;
	description: string;
	value: string;
	maskedValue?: string;
	isSecret?: boolean;
	isConfigured?: boolean;
	isSaving?: boolean;
	error?: string;
	successMessage?: string;
	placeholder?: string;
	onSave: (value: string) => Promise<unknown>;
	onReveal?: () => void;
}

export const ConfigField = ({
	id,
	label,
	description,
	value,
	maskedValue,
	isSecret = false,
	isConfigured = false,
	isSaving = false,
	error,
	successMessage,
	placeholder,
	onSave,
	onReveal,
}: ConfigFieldProps) => {
	const [draft, setDraft] = useState(value);
	const [revealed, setRevealed] = useState(false);
	const [localSaving, setLocalSaving] = useState(false);
	const [localError, setLocalError] = useState<string | undefined>(error);
	const [localSuccess, setLocalSuccess] = useState<string | undefined>(
		successMessage,
	);
	const inputRef = useRef<HTMLInputElement>(null);
	const isDirty = draft !== value;
	const saving = isSaving || localSaving;

	// When the external value changes (e.g. after save), sync the draft
	const handleValueChange = useCallback((newVal: string) => {
		setDraft(newVal);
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
	}, [draft, onSave]);

	const handleReveal = useCallback(() => {
		if (onReveal) {
			onReveal();
			setRevealed(true);
			return;
		}
		setRevealed((prev) => !prev);
	}, [onReveal]);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (e.key === "Enter" && isDirty && draft.trim()) {
				e.preventDefault();
				void handleSave();
			}
		},
		[isDirty, draft, handleSave],
	);

	// What to show in the input
	const displayValue = (() => {
		if (isSecret && !revealed && isConfigured && maskedValue) {
			return maskedValue;
		}
		if (isSecret && !revealed && isConfigured && !maskedValue) {
			// Show bullet masking if we have a configured secret but no explicit maskedValue
			return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
		}
		return draft;
	})();

	const statusMessage = localError ? (
		<span className="text-destructive">{localError}</span>
	) : localSuccess ? (
		<span className="flex items-center gap-1 text-emerald-600">
			<CheckCircle2Icon className="size-3" />
			{localSuccess}
		</span>
	) : error ? (
		<span className="text-destructive">{error}</span>
	) : successMessage ? (
		<span className="flex items-center gap-1 text-emerald-600">
			<CheckCircle2Icon className="size-3" />
			{successMessage}
		</span>
	) : null;

	return (
		<div className="space-y-1.5">
			<div>
				<label htmlFor={id} className="text-sm font-medium leading-none">
					{label}
				</label>
				<p className="text-sm text-muted-foreground mt-0.5">{description}</p>
			</div>
			<div className="flex items-center gap-2">
				<div className="relative flex-1">
					<Input
						ref={inputRef}
						id={id}
						type={isSecret && !revealed ? "text" : "text"}
						value={displayValue}
						onChange={(e) => handleValueChange(e.target.value)}
						onKeyDown={handleKeyDown}
						placeholder={placeholder}
						disabled={saving}
						className={isSecret && !revealed && isConfigured ? "font-mono" : ""}
					/>
				</div>
				{isSecret && isConfigured && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								onClick={handleReveal}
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
				<Button
					type="button"
					variant={isDirty ? "default" : "secondary"}
					size="sm"
					disabled={saving || !isDirty || !draft.trim()}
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
