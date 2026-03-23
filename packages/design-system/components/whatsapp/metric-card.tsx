import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";

export const MetricCard = ({
	title,
	value,
	detail,
	icon,
}: {
	title: string;
	value: string;
	detail: string;
	icon: ReactNode;
}) => (
	<Card>
		<CardHeader className="flex flex-row items-start justify-between space-y-0 pb-3">
			<div className="space-y-1">
				<CardTitle className="text-sm font-medium text-muted-foreground">
					{title}
				</CardTitle>
				<div className="text-2xl font-semibold tracking-tight">{value}</div>
			</div>
			<div className="rounded-md border bg-muted p-2 text-muted-foreground">
				{icon}
			</div>
		</CardHeader>
		<CardContent className="pt-0 text-sm text-muted-foreground">
			{detail}
		</CardContent>
	</Card>
);
