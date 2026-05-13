import type { Conversation } from "@repo/domain";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ScreenShell } from "./ScreenShell";

export type ConversationThreadScreenProps = {
	readonly conversation: Conversation;
	readonly onBackToInbox: () => void;
	readonly onOpenSettings: () => void;
};

export const ConversationThreadScreen = ({
	conversation,
	onBackToInbox,
	onOpenSettings,
}: ConversationThreadScreenProps): React.JSX.Element => (
	<ScreenShell
		description="Thread placeholder using React Native primitives. Reply composer and realtime sync are intentionally left for later slices."
		eyebrow="Conversation"
		title={conversation.contact.name}
	>
		<View style={styles.stack}>
			<Text style={styles.subject}>{conversation.subject}</Text>
			{conversation.messages.map((message) => (
				<View
					key={message.id}
					style={[
						styles.message,
						message.direction === "outbound" ? styles.outbound : styles.inbound,
					]}
				>
					<Text style={styles.author}>{message.authorLabel}</Text>
					<Text style={styles.body}>{message.body}</Text>
					<Text style={styles.meta}>
						{message.direction} · {message.deliveryStatus}
					</Text>
				</View>
			))}
			<View style={styles.actions}>
				<Pressable
					accessibilityRole="button"
					onPress={onBackToInbox}
					style={styles.secondaryButton}
				>
					<Text style={styles.secondaryButtonText}>Back to inbox</Text>
				</Pressable>
				<Pressable
					accessibilityRole="button"
					onPress={onOpenSettings}
					style={styles.secondaryButton}
				>
					<Text style={styles.secondaryButtonText}>Diagnostics</Text>
				</Pressable>
			</View>
		</View>
	</ScreenShell>
);

const styles = StyleSheet.create({
	actions: {
		flexDirection: "row",
		gap: 10,
	},
	author: {
		color: "#0f172a",
		fontSize: 13,
		fontWeight: "700",
	},
	body: {
		color: "#334155",
		fontSize: 16,
		lineHeight: 23,
	},
	inbound: {
		alignSelf: "flex-start",
		backgroundColor: "#f8fafc",
	},
	message: {
		borderColor: "#dbe4ee",
		borderRadius: 16,
		borderWidth: 1,
		gap: 4,
		maxWidth: "92%",
		padding: 14,
	},
	meta: {
		color: "#64748b",
		fontSize: 12,
	},
	outbound: {
		alignSelf: "flex-end",
		backgroundColor: "#dbeafe",
	},
	secondaryButton: {
		alignItems: "center",
		borderColor: "#2563eb",
		borderRadius: 14,
		borderWidth: 1,
		flex: 1,
		paddingHorizontal: 12,
		paddingVertical: 14,
	},
	secondaryButtonText: {
		color: "#2563eb",
		fontSize: 15,
		fontWeight: "700",
	},
	stack: {
		gap: 12,
	},
	subject: {
		color: "#0f172a",
		fontSize: 17,
		fontWeight: "700",
	},
});
