export type StopAiResult = {
	readonly ok: boolean;
	readonly stoppedAt?: string;
	readonly channelsUpdated?: number;
	readonly campaignsUpdated?: number;
	readonly auditLogged?: boolean;
	readonly activeJobsCancelled?: number;
	readonly conversationsMarkedNeedsHuman?: number;
	readonly pendingDraftsRejected?: number;
};

export const formatStopAiResult = (result: StopAiResult): string => {
	if (!result.ok) return "STOP AI failed.";
	const jobs = result.activeJobsCancelled ?? 0;
	const drafts = result.pendingDraftsRejected ?? 0;
	const conversations = result.conversationsMarkedNeedsHuman ?? 0;
	return `AI stopped. Cancelled ${jobs} automation jobs, rejected ${drafts} pending drafts, and marked ${conversations} conversations for human review.`;
};
