"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import type { AccountAlert } from "@repo/domain";
import type { Route } from "next";
import { useRouter } from "next/navigation";

const severityVariant = (severity: AccountAlert["severity"]) => {
	switch (severity) {
		case "critical":
			return "destructive" as const;
		case "high":
			return "outline" as const;
		case "medium":
			return "secondary" as const;
		default:
			return "secondary" as const;
	}
};

const statusVariant = (status: AccountAlert["status"]) => {
	switch (status) {
		case "resolved":
			return "secondary" as const;
		case "acknowledged":
			return "outline" as const;
		default:
			return "destructive" as const;
	}
};

const formatDateTime = (value: string) => new Date(value).toLocaleString();

const severityOptions: Array<{
	value?: AccountAlert["severity"];
	label: string;
}> = [
	{ value: undefined, label: "All severities" },
	{ value: "critical", label: "Critical" },
	{ value: "high", label: "High" },
	{ value: "medium", label: "Medium" },
	{ value: "low", label: "Low" },
	{ value: "info", label: "Info" },
];

const statusOptions: Array<{ value?: AccountAlert["status"]; label: string }> =
	[
		{ value: undefined, label: "All statuses" },
		{ value: "open", label: "Open" },
		{ value: "acknowledged", label: "Acknowledged" },
		{ value: "resolved", label: "Resolved" },
	];

const buildHref = (
	severity?: AccountAlert["severity"],
	status?: AccountAlert["status"],
) => {
	const query = new URLSearchParams();
	if (severity) {
		query.set("severity", severity);
	}
	if (status) {
		query.set("status", status);
	}
	const queryString = query.toString();
	return (
		queryString.length > 0 ? `/operations?${queryString}` : "/operations"
	) as Route;
};

const AccountAlertsFilters = ({
	selectedSeverity,
	selectedStatus,
}: {
	selectedSeverity?: AccountAlert["severity"];
	selectedStatus?: AccountAlert["status"];
}) => {
	const router = useRouter();

	return (
		<div className="flex flex-wrap gap-4 text-sm">
			<div className="flex items-center gap-2">
				<span className="text-muted-foreground">Severity:</span>
				<Select
					onValueChange={(value) =>
						router.push(
							buildHref(
								value === "all"
									? undefined
									: (value as AccountAlert["severity"]),
								selectedStatus,
							),
						)
					}
					value={selectedSeverity ?? "all"}
				>
					<SelectTrigger
						aria-label="Filter account alerts by severity"
						className="h-9 w-[180px]"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{severityOptions.map((option) => (
							<SelectItem key={option.label} value={option.value ?? "all"}>
								{option.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<div className="flex items-center gap-2">
				<span className="text-muted-foreground">Status:</span>
				<Select
					onValueChange={(value) =>
						router.push(
							buildHref(
								selectedSeverity,
								value === "all" ? undefined : (value as AccountAlert["status"]),
							),
						)
					}
					value={selectedStatus ?? "all"}
				>
					<SelectTrigger
						aria-label="Filter account alerts by status"
						className="h-9 w-[180px]"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{statusOptions.map((option) => (
							<SelectItem key={option.label} value={option.value ?? "all"}>
								{option.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		</div>
	);
};

export const AccountAlertsPanel = ({
	alerts,
	selectedSeverity,
	selectedStatus,
}: {
	alerts: readonly AccountAlert[];
	selectedSeverity?: AccountAlert["severity"];
	selectedStatus?: AccountAlert["status"];
}) => (
	<Card className="mb-8">
		<CardHeader>
			<CardTitle>Account alerts</CardTitle>
			<CardDescription>
				Recent operational alerts aggregated from audit logs, webhook events,
				and outbox state.
			</CardDescription>
		</CardHeader>
		<CardContent className="space-y-4">
			<AccountAlertsFilters
				selectedSeverity={selectedSeverity}
				selectedStatus={selectedStatus}
			/>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Severity</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Type</TableHead>
						<TableHead>Description</TableHead>
						<TableHead>Time</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{alerts.length === 0 ? (
						<TableRow>
							<TableCell className="text-muted-foreground" colSpan={5}>
								No account alerts matched the current filters.
							</TableCell>
						</TableRow>
					) : (
						alerts.map((alert) => (
							<TableRow key={alert.id}>
								<TableCell>
									<Badge variant={severityVariant(alert.severity)}>
										{alert.severity}
									</Badge>
								</TableCell>
								<TableCell>
									<Badge variant={statusVariant(alert.status)}>
										{alert.status}
									</Badge>
								</TableCell>
								<TableCell className="font-medium">{alert.type}</TableCell>
								<TableCell className="max-w-[520px] truncate">
									{alert.description}
								</TableCell>
								<TableCell className="text-muted-foreground">
									{formatDateTime(alert.createdAt)}
								</TableCell>
							</TableRow>
						))
					)}
				</TableBody>
			</Table>
		</CardContent>
	</Card>
);
