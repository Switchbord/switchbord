"use client";

import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";

export const InboxDashboard = () => {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Inbox Dashboard</CardTitle>
			</CardHeader>
			<CardContent className="text-sm text-muted-foreground">
				This component has been deprecated in favor of the production inbox
				workspace.
			</CardContent>
		</Card>
	);
};
