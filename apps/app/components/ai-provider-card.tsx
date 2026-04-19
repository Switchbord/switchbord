import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Badge } from "@repo/design-system/components/ui/badge";
import { CheckCircle2Icon, CircleIcon } from "lucide-react";
import Link from "next/link";

type AiProviderCardProps = {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly colorClass: string;
	readonly configured: boolean;
	readonly href: string;
};

const providerColorMap: Record<string, string> = {
	openai: "text-green-600 dark:text-green-400",
	anthropic: "text-orange-500 dark:text-orange-400",
	openrouter: "text-purple-600 dark:text-purple-400",
};

export const AiProviderCard = ({
	id,
	label,
	description,
	configured,
	href,
}: AiProviderCardProps) => {
	const colorClass = providerColorMap[id] ?? "text-muted-foreground";

	return (
		<Link href={href as never}>
			<Card className="transition-colors hover:bg-accent/50 border-border/70">
				<CardHeader className="pb-3">
					<div className="flex items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<CircleIcon
								className={`size-2.5 fill-current ${colorClass}`}
							/>
							<CardTitle className="text-sm font-semibold">
								{label}
							</CardTitle>
						</div>
						{configured ? (
							<Badge
								className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								variant="outline"
							>
								<CheckCircle2Icon className="size-3" />
								Connected
							</Badge>
						) : (
							<Badge
								className="text-muted-foreground"
								variant="outline"
							>
								Not connected
							</Badge>
						)}
					</div>
					<CardDescription className="text-xs">
						{description}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<p className="text-xs text-muted-foreground">
						{configured
							? "Manage API key and settings"
							: "Connect to get started"}
					</p>
				</CardContent>
			</Card>
		</Link>
	);
};
