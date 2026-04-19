"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import { HelpCircleIcon, TriangleAlertIcon } from "lucide-react";
import { type FormEvent, useState, useTransition } from "react";
import { useSettingsOverview } from "./settings-context";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SaveStatus = ({ status }: { status: SaveState }) => {
	if (status.kind === "idle") {
		return null;
	}
	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

export const RetentionSettingsSection = () => {
	const { overview, setOverview } = useSettingsOverview();

	// Read initial values from workspace metadata — retention settings
	// are stored directly on the workspace row, not in SettingsOverview.
	// Default to disabled/365 days until the API populates them.
	const [enabled, setEnabled] = useState(false);
	const [retentionDays, setRetentionDays] = useState<number>(365);
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [, startTransition] = useTransition();

	const handleRetentionSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		const clampedDays = Math.max(retentionDays, 30);

		startTransition(() => {
			void fetch("/api/settings/retention", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					dataRetentionEnabled: enabled,
					retentionDays: clampedDays,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: typeof overview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					setOverview(body.overview);
					setSaveStatus({
						kind: "saved",
						message: "Retention settings updated.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "Something went wrong.";
					setSaveStatus({
						kind: "error",
						message: errorCode,
					});
				});
		});
	};

	return (
		<section className="flex flex-col py-8 first:pt-4 border-b border-border/70 last:border-0 w-full mb-6">
			<div className="mb-6 space-y-1">
				<h2 className="text-xl font-semibold tracking-tight">
					Data retention
				</h2>
				<p className="text-sm text-muted-foreground">
					Configure automatic data deletion for this workspace. When enabled,
					data older than the retention period will be permanently deleted on
					each sweep.
				</p>
			</div>

			{enabled && (
				<Alert className="mb-6" variant="destructive">
					<TriangleAlertIcon className="h-4 w-4" />
					<AlertTitle>Irreversible deletion</AlertTitle>
					<AlertDescription>
						Enabling data retention will permanently delete messaging events,
						conversations, and audit logs older than the configured retention
						period. This action cannot be undone. Ensure this aligns with your
						organization's data retention and compliance requirements before
						enabling.
					</AlertDescription>
				</Alert>
			)}

			<div className="space-y-6 flex flex-col">
				<form
					className="flex flex-col gap-5"
					onSubmit={handleRetentionSubmit}
				>
					<FieldGroup>
						<Field orientation="horizontal">
							<Switch
								checked={enabled}
								onCheckedChange={(checked) => setEnabled(checked)}
							/>
							<FieldContent>
								<FieldTitle className="flex items-center gap-2">
									Enable data retention
									<TooltipProvider>
										<Tooltip>
											<TooltipTrigger asChild>
												<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
											</TooltipTrigger>
											<TooltipContent>
												<p>
													When enabled, the retention sweep cron job will
													automatically delete old data for this workspace
													according to the retention period below.
												</p>
											</TooltipContent>
										</Tooltip>
									</TooltipProvider>
								</FieldTitle>
								<FieldDescription>
									Disabling retention will stop automatic deletion but will not
									restore previously deleted data.
								</FieldDescription>
							</FieldContent>
						</Field>
						<Field>
							<FieldLabel
								htmlFor="retention-days"
								className="flex items-center gap-2"
							>
								Retention period (days)
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent>
											<p>
												How long data is retained before automatic deletion.
												Minimum 30 days. Set to null to keep data forever (when
												retention is disabled).
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
							</FieldLabel>
							<Input
								id="retention-days"
								min={30}
								disabled={!enabled}
								onChange={(event) =>
									setRetentionDays(Number(event.target.value))
								}
								type="number"
								value={retentionDays}
							/>
							<FieldDescription>
								{enabled
									? `Data older than ${retentionDays} days will be permanently deleted on each sweep.`
									: "Enable data retention to configure the retention period."}
							</FieldDescription>
						</Field>
					</FieldGroup>
					<div className="flex items-center justify-between gap-3">
						<SaveStatus status={saveStatus} />
						<Button type="submit" disabled={!enabled}>
							Save retention settings
						</Button>
					</div>
				</form>
			</div>
		</section>
	);
};
