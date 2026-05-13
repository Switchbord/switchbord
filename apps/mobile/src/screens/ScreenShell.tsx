import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

export type ScreenShellProps = {
	readonly eyebrow: string;
	readonly title: string;
	readonly description: string;
	readonly children: ReactNode;
};

export const ScreenShell = ({
	eyebrow,
	title,
	description,
	children,
}: ScreenShellProps): React.JSX.Element => (
	<ScrollView contentContainerStyle={styles.container}>
		<Text style={styles.eyebrow}>{eyebrow}</Text>
		<Text style={styles.title}>{title}</Text>
		<Text style={styles.description}>{description}</Text>
		<View style={styles.card}>{children}</View>
	</ScrollView>
);

const styles = StyleSheet.create({
	card: {
		backgroundColor: "#ffffff",
		borderColor: "#dbe4ee",
		borderRadius: 20,
		borderWidth: 1,
		gap: 12,
		padding: 18,
		shadowColor: "#0f172a",
		shadowOffset: { height: 8, width: 0 },
		shadowOpacity: 0.08,
		shadowRadius: 18,
	},
	container: {
		backgroundColor: "#f8fafc",
		flexGrow: 1,
		gap: 12,
		padding: 24,
		paddingTop: 72,
	},
	description: {
		color: "#475569",
		fontSize: 16,
		lineHeight: 24,
		marginBottom: 12,
	},
	eyebrow: {
		color: "#2563eb",
		fontSize: 12,
		fontWeight: "700",
		letterSpacing: 1,
		textTransform: "uppercase",
	},
	title: {
		color: "#0f172a",
		fontSize: 32,
		fontWeight: "800",
		letterSpacing: -0.8,
	},
});
