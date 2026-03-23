import type { Conversation } from "@repo/domain";
import { Badge } from "../ui/badge";

const toneMap: Record<
	Conversation["status"],
	"default" | "secondary" | "destructive" | "outline"
> = {
	open: "default",
	pending: "secondary",
	needs_template: "destructive",
	resolved: "outline",
};

const labelMap: Record<Conversation["status"], string> = {
	open: "Open",
	pending: "Pending",
	needs_template: "Template Required",
	resolved: "Resolved",
};

export const ConversationStatusBadge = ({
	status,
}: {
	status: Conversation["status"];
}) => <Badge variant={toneMap[status]}>{labelMap[status]}</Badge>;
