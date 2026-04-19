import type { Campaign, Conversation, Template } from "@repo/domain";
import type { CampaignPerformanceRow } from "@/components/campaign-performance-tab";
import type { OperatorPerformanceRow } from "@/components/operator-performance-tab";
import type { TemplatePerformanceRow } from "@/components/template-performance-tab";

/**
 * Compute operator performance metrics from a list of conversations.
 * Groups conversations by their assigned operator and calculates:
 * - Messages handled (total outbound messages by that operator)
 * - Average response time (approximation from conversation timestamps)
 * - Resolution rate (% of assigned conversations with "resolved" status)
 */
export const computeOperatorPerformance = (
	conversations: readonly Conversation[],
): readonly OperatorPerformanceRow[] => {
	const operatorMap = new Map<
		string,
		{
			name: string;
			email: string;
			conversations: Conversation[];
			totalMessages: number;
		}
	>();

	for (const conv of conversations) {
		if (!conv.assignee) continue;

		const existing = operatorMap.get(conv.assignee.id);
		if (existing) {
			existing.conversations.push(conv);
			existing.totalMessages += conv.messages.filter(
				(m) =>
					m.direction === "outbound" &&
					m.authorLabel === conv.assignee?.name,
			).length;
		} else {
			operatorMap.set(conv.assignee.id, {
				name: conv.assignee.name,
				email: conv.assignee.email,
				conversations: [conv],
				totalMessages: conv.messages.filter(
					(m) =>
						m.direction === "outbound" &&
						m.authorLabel === conv.assignee?.name,
				).length,
			});
		}
	}

	const rows: OperatorPerformanceRow[] = [];

	for (const [operatorId, data] of operatorMap) {
		const resolvedCount = data.conversations.filter(
			(c) => c.status === "resolved",
		).length;
		const resolutionRate =
			data.conversations.length > 0
				? (resolvedCount / data.conversations.length) * 100
				: 0;

		// Approximate avg response: for each conversation, find time between
		// first inbound and first outbound by this operator
		const responseTimes: number[] = [];
		for (const conv of data.conversations) {
			const firstInbound = conv.messages
				.filter((m) => m.direction === "inbound")
				.sort(
					(a, b) =>
						new Date(a.createdAt).getTime() -
						new Date(b.createdAt).getTime(),
				)[0];
			const firstOutbound = conv.messages
				.filter(
					(m) =>
						m.direction === "outbound" &&
						m.authorLabel === data.name,
				)
				.sort(
					(a, b) =>
						new Date(a.createdAt).getTime() -
						new Date(b.createdAt).getTime(),
				)[0];

			if (firstInbound && firstOutbound) {
				const diffMs =
					new Date(firstOutbound.createdAt).getTime() -
					new Date(firstInbound.createdAt).getTime();
				if (diffMs > 0) {
					responseTimes.push(diffMs / (1000 * 60)); // minutes
				}
			}
		}

		const avgResponseMinutes =
			responseTimes.length > 0
				? responseTimes.reduce((s, t) => s + t, 0) /
					responseTimes.length
				: 0;

		rows.push({
			operatorId,
			operatorName: data.name,
			operatorEmail: data.email,
			messagesHandled: data.totalMessages,
			avgResponseMinutes: Math.round(avgResponseMinutes * 10) / 10,
			resolutionRate: Math.round(resolutionRate * 10) / 10,
		});
	}

	// Sort by messages handled descending
	return rows.sort((a, b) => b.messagesHandled - a.messagesHandled);
};

/**
 * Compute template performance metrics from templates and conversations.
 * Uses template name matching in messages to determine usage.
 */
export const computeTemplatePerformance = (
	templates: readonly Template[],
	conversations: readonly Conversation[],
): readonly TemplatePerformanceRow[] => {
	// Build a map of template name -> usage stats from messages
	const templateStats = new Map<
		string,
		{ timesUsed: number; delivered: number; read: number }
	>();

	for (const conv of conversations) {
		for (const msg of conv.messages) {
			if (msg.templateName) {
				const existing = templateStats.get(msg.templateName);
				if (existing) {
					existing.timesUsed += 1;
					if (
						msg.deliveryStatus === "delivered" ||
						msg.deliveryStatus === "read"
					) {
						existing.delivered += 1;
					}
					if (msg.deliveryStatus === "read") {
						existing.read += 1;
					}
				} else {
					templateStats.set(msg.templateName, {
						timesUsed: 1,
						delivered:
							msg.deliveryStatus === "delivered" ||
							msg.deliveryStatus === "read"
								? 1
								: 0,
						read: msg.deliveryStatus === "read" ? 1 : 0,
					});
				}
			}
		}
	}

	// Match templates to their usage stats
	const rows: TemplatePerformanceRow[] = templates.map((template) => {
		const stats = templateStats.get(template.name);
		const timesUsed = stats?.timesUsed ?? 0;
		const deliveryRate =
			timesUsed > 0 && stats
				? (stats.delivered / timesUsed) * 100
				: 0;
		const readRate =
			timesUsed > 0 && stats ? (stats.read / timesUsed) * 100 : 0;

		return {
			templateId: template.id,
			templateName: template.name,
			timesUsed,
			deliveryRate: Math.round(deliveryRate * 10) / 10,
			readRate: Math.round(readRate * 10) / 10,
		};
	});

	// Sort by times used descending
	return rows.sort((a, b) => b.timesUsed - a.timesUsed);
};

/**
 * Compute campaign performance metrics from campaigns and conversations.
 * Uses campaign sent/delivered counts plus message data for response rates.
 */
export const computeCampaignPerformance = (
	campaigns: readonly Campaign[],
	conversations: readonly Conversation[],
): readonly CampaignPerformanceRow[] => {
	return campaigns.map((campaign) => {
		const deliveryRate =
			campaign.sentCount > 0
				? (campaign.deliveredCount / campaign.sentCount) * 100
				: 0;

		// Approximate response rate: find conversations where the campaign template
		// was used and the contact replied (inbound message after outbound)
		const campaignConvos = conversations.filter((conv) =>
			conv.messages.some(
				(m) =>
					m.direction === "outbound" &&
					m.templateName === campaign.messageTemplate,
			),
		);

		const respondedConvos = campaignConvos.filter((conv) => {
			const outboundIndex = conv.messages.findIndex(
				(m) =>
					m.direction === "outbound" &&
					m.templateName === campaign.messageTemplate,
			);
			if (outboundIndex === -1) return false;
			return conv.messages.some(
				(m, i) => m.direction === "inbound" && i > outboundIndex,
			);
		});

		const responseRate =
			campaignConvos.length > 0
				? (respondedConvos.length / campaignConvos.length) * 100
				: 0;

		return {
			campaignId: campaign.id,
			campaignName: campaign.name,
			status: campaign.status,
			messagesSent: campaign.sentCount,
			deliveryRate: Math.round(deliveryRate * 10) / 10,
			responseRate: Math.round(responseRate * 10) / 10,
		};
	}).sort((a, b) => b.messagesSent - a.messagesSent);
};
