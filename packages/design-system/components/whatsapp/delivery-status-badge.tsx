import type { Message } from "@repo/domain";
import { Badge } from "../ui/badge";

const toneMap: Record<
	Message["deliveryStatus"],
	"default" | "secondary" | "destructive" | "outline"
> = {
	draft: "outline",
	queued: "secondary",
	accepted: "secondary",
	sent: "secondary",
	delivered: "default",
	read: "default",
	failed: "destructive",
};

export const DeliveryStatusBadge = ({
	status,
}: {
	status: Message["deliveryStatus"];
}) => <Badge variant={toneMap[status]}>{status}</Badge>;
