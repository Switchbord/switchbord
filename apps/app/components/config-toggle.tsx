"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Switch } from "@repo/design-system/components/ui/switch";
import { useCallback, useState } from "react";

interface ConfigToggleProps {
	id: string;
	label: string;
	description: string;
	checked: boolean;
	isSaving?: boolean;
	onSave: (checked: boolean) => Promise<undefined | unknown>;
}

export const ConfigToggle = ({
	id,
	label,
	description,
	checked,
	isSaving = false,
	onSave,
}: ConfigToggleProps) => {
	const [localSaving, setLocalSaving] = useState(false);
	const [localChecked, setLocalChecked] = useState(checked);
	const [error, setError] = useState<string | undefined>();

	const saving = isSaving || localSaving;

	const handleToggle = useCallback(async () => {
		const next = !localChecked;
		setLocalChecked(next);
		setLocalSaving(true);
		setError(undefined);
		try {
			await onSave(next);
		} catch (err) {
			const msg =
				err instanceof Error ? err.message : "Failed to update. Try again.";
			setError(msg);
			setLocalChecked(!next); // revert on error
		} finally {
			setLocalSaving(false);
		}
	}, [localChecked, onSave]);

	return (
		<div className="space-y-1.5">
			<div className="flex items-start justify-between gap-3">
				<div className="flex-1 min-w-0">
					<label htmlFor={id} className="text-sm font-medium leading-none">
						{label}
					</label>
					<p className="text-sm text-muted-foreground mt-0.5">{description}</p>
				</div>
				<div className="flex items-center gap-3 shrink-0">
					<Switch
						id={id}
						checked={localChecked}
						onCheckedChange={() => void handleToggle()}
						disabled={saving}
					/>
					{localChecked ? (
						<Badge
							variant="outline"
							className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
						>
							Active
						</Badge>
					) : (
						<Badge variant="outline" className="text-muted-foreground">
							Inactive
						</Badge>
					)}
				</div>
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
		</div>
	);
};
