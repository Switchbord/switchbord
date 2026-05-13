import type { Conversation, WorkspaceContext } from "@repo/domain";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ScreenShell } from "./ScreenShell";

export type InboxListScreenProps = {
	readonly workspace: WorkspaceContext;
	readonly conversations: readonly Conversation[];
	readonly onSelectConversation: (conversationId: string) => void;
	readonly onOpenSettings: () => void;
};

export const InboxListScreen = ({
	workspace,
	conversations,
	onSelectConversation,
	onOpenSettings,
}: InboxListScreenProps): React.JSX.Element => (
	<ScreenShell
		description={`Operator queue for ${workspace.name}. Replace placeholder rows with Supabase inbox queries in the next mobile slice.`}
		eyebrow="Inbox"
		title="Conversation queue"
	>
		<View style={styles.stack}>
			{conversations.length === 0 ? (
				<Text style={styles.body}>No conversations loaded.</Text>
			) : (
				conversations.map((conversation) => (
					<Pressable
						accessibilityRole="button"
						key={conversation.id}
						onPress={() => onSelectConversation(conversation.id)}
						style={styles.row}
					>
						<View style={styles.rowHeader}>
							<Text style={styles.contactName}>
								{conversation.contact.name}
							</Text>
							<Text style={styles.badge}>
								{conversation.unreadCount} unread
							</Text>
						</View>
						<Text style={styles.subject}>{conversation.subject}</Text>
						<Text style={styles.meta}>
							{conversation.queue} · {conversation.status} ·{" "}
							{conversation.channel.displayName ??
								conversation.channel.provider}
						</Text>
					</Pressable>
				))
			)}
			<Pressable
				accessibilityRole="button"
				onPress={onOpenSettings}
				style={styles.secondaryButton}
			>
				<Text style={styles.secondaryButtonText}>Settings / Diagnostics</Text>
			</Pressable>
		</View>
	</ScreenShell>
);

const styles = StyleSheet.create({
	badge: {
		backgroundColor: "#dbeafe",
		borderRadius: 999,
		color: "#1d4ed8",
		fontSize: 12,
		fontWeight: "700",
		paddingHorizontal: 10,
		paddingVertical: 4,
	},
	body: {
		color: "#334155",
		fontSize: 16,
		lineHeight: 24,
	},
	contactName: {
		color: "#0f172a",
		fontSize: 17,
		fontWeight: "800",
	},
	meta: {
		color: "#64748b",
		fontSize: 13,
	},
	row: {
		backgroundColor: "#f8fafc",
		borderColor: "#dbe4ee",
		borderRadius: 14,
		borderWidth: 1,
		gap: 6,
		padding: 14,
	},
	rowHeader: {
		alignItems: "center",
		flexDirection: "row",
		justifyContent: "space-between",
	},
	secondaryButton: {
		alignItems: "center",
		borderColor: "#2563eb",
		borderRadius: 14,
		borderWidth: 1,
		paddingHorizontal: 16,
		paddingVertical: 14,
	},
	secondaryButtonText: {
		color: "#2563eb",
		fontSize: 16,
		fontWeight: "700",
	},
	stack: {
		gap: 12,
	},
	subject: {
		color: "#334155",
		fontSize: 15,
	},
});
