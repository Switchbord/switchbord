"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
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
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import type { CustomerDataSettings, SettingsOverview } from "@repo/domain";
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

export const SettingsCustomerDataSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const [customerDataForm, setCustomerDataForm] = useState(
		overview.customerData,
	);
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [, startTransition] = useTransition();

	const defaultPolicy: CustomerDataSettings = {
		retentionWindowDays: 365,
		exportCadence: "weekly",
		deletionRequestEmail: `privacy@${overview.workspace.slug}.local`,
		piiAccess: "standard",
		allowCsvExports: true,
	};

	const isDefaultSetting = (key: keyof CustomerDataSettings) =>
		customerDataForm[key] === defaultPolicy[key];

	const applyGDPRBaseline = () => {
		setCustomerDataForm((current) => ({
			...current,
			retentionWindowDays: 90,
			exportCadence: "monthly",
			piiAccess: "restricted",
			allowCsvExports: false,
		}));
	};

	const handleCustomerDataSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		startTransition(() => {
			void fetch("/api/settings/customer-data", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(customerDataForm),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					setOverview(body.overview);
					setCustomerDataForm(body.overview.customerData);
					setSaveStatus({
						kind: "saved",
						message: "Customer-data policy updated.",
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
			<div className="mb-6 space-y-1 flex justify-between items-start">
				<div>
					<h2 className="text-xl font-semibold tracking-tight">
						Customer-data policy
					</h2>
					<p className="text-sm text-muted-foreground">
						Control retention, export cadence, and PII access defaults for this
						workspace.
					</p>
				</div>
				<Button variant="outline" size="sm" onClick={applyGDPRBaseline}>
					Apply GDPR Baseline
				</Button>
			</div>

			<Alert className="mb-6">
				<TriangleAlertIcon className="h-4 w-4" />
				<AlertTitle>Legal Disclaimer</AlertTitle>
				<AlertDescription>
					These are internal workspace policy mechanisms, not Meta WhatsApp
					provider settings, and do not constitute legal compliance. Please
					refer to the{" "}
					<a
						href="https://docs.switchbord.ai/security/data-protection"
						className="underline underline-offset-4"
					>
						internal docs
					</a>{" "}
					for more details.
				</AlertDescription>
			</Alert>

			<div className="space-y-6 flex flex-col">
				<form
					className="flex flex-col gap-5"
					onSubmit={handleCustomerDataSubmit}
				>
					<FieldGroup>
						<Field>
							<FieldLabel
								htmlFor="retention-window-days"
								className="flex items-center gap-2"
							>
								Retention window (days)
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent>
											<p>
												How long conversational and customer interaction records
												remain accessible.
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
								<Badge variant="outline">
									{isDefaultSetting("retentionWindowDays")
										? "Default"
										: "Workspace Override"}
								</Badge>
							</FieldLabel>
							<Input
								id="retention-window-days"
								min={30}
								onChange={(event) =>
									setCustomerDataForm((current) => ({
										...current,
										retentionWindowDays: Number(event.target.value),
									}))
								}
								type="number"
								value={customerDataForm.retentionWindowDays}
							/>
						</Field>
						<Field>
							<FieldLabel className="flex items-center gap-2">
								Export cadence
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent>
											<p>
												Frequency at which automated bulk exports of customer
												data are compiled.
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
								<Badge variant="outline">
									{isDefaultSetting("exportCadence")
										? "Default"
										: "Workspace Override"}
								</Badge>
							</FieldLabel>
							<Select
								onValueChange={(value) =>
									setCustomerDataForm((current) => ({
										...current,
										exportCadence:
											value as CustomerDataSettings["exportCadence"],
									}))
								}
								value={customerDataForm.exportCadence}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="daily">Daily</SelectItem>
										<SelectItem value="weekly">Weekly</SelectItem>
										<SelectItem value="monthly">Monthly</SelectItem>
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel
								htmlFor="deletion-request-email"
								className="flex items-center gap-2"
							>
								Deletion request email
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent>
											<p>
												Internal email address routed for user deletion or data
												access requests.
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
								<Badge variant="outline">
									{isDefaultSetting("deletionRequestEmail")
										? "Default"
										: "Workspace Override"}
								</Badge>
							</FieldLabel>
							<Input
								id="deletion-request-email"
								onChange={(event) =>
									setCustomerDataForm((current) => ({
										...current,
										deletionRequestEmail: event.target.value,
									}))
								}
								type="email"
								value={customerDataForm.deletionRequestEmail}
							/>
						</Field>
						<Field>
							<FieldLabel className="flex items-center gap-2">
								PII access
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent>
											<p>
												Controls whether standard operators can view Personally
												Identifiable Information.
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
								<Badge variant="outline">
									{isDefaultSetting("piiAccess")
										? "Default"
										: "Workspace Override"}
								</Badge>
							</FieldLabel>
							<Select
								onValueChange={(value) =>
									setCustomerDataForm((current) => ({
										...current,
										piiAccess: value as CustomerDataSettings["piiAccess"],
									}))
								}
								value={customerDataForm.piiAccess}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="standard">Standard</SelectItem>
										<SelectItem value="restricted">Restricted</SelectItem>
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field orientation="horizontal">
							<Switch
								checked={customerDataForm.allowCsvExports}
								onCheckedChange={(checked) =>
									setCustomerDataForm((current) => ({
										...current,
										allowCsvExports: checked,
									}))
								}
							/>
							<FieldContent>
								<FieldTitle className="flex items-center gap-2">
									Allow CSV exports
									<TooltipProvider>
										<Tooltip>
											<TooltipTrigger asChild>
												<HelpCircleIcon className="h-4 w-4 text-muted-foreground" />
											</TooltipTrigger>
											<TooltipContent>
												<p>
													Allows workspace operators to download bulk tabular
													customer data directly in CSV format.
												</p>
											</TooltipContent>
										</Tooltip>
									</TooltipProvider>
									<Badge variant="outline">
										{isDefaultSetting("allowCsvExports")
											? "Default"
											: "Workspace Override"}
									</Badge>
								</FieldTitle>
								<FieldDescription>
									Disable this if customer exports should stay API-only.
								</FieldDescription>
							</FieldContent>
						</Field>
					</FieldGroup>
					<div className="flex items-center justify-between gap-3">
						<SaveStatus status={saveStatus} />
						<Button type="submit">Save customer data policy</Button>
					</div>
				</form>
			</div>
		</section>
	);
};
