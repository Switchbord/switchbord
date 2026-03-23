import type { Conversation } from "@repo/domain";
import { Badge } from "../ui/badge";

export const ServiceWindowBadge = ({
	state,
}: {
	state: Conversation["serviceWindowState"];
}) =>
	state === "open" ? (
		<Badge variant="default">Freeform Allowed</Badge>
	) : (
		<Badge variant="destructive">Template Only</Badge>
	);
