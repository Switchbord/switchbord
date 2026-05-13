import { Pressable, StyleSheet, Text, View } from "react-native";
import { ScreenShell } from "./ScreenShell";

export type BootAuthScreenProps = {
	readonly onContinue: () => void;
};

export const BootAuthScreen = ({
	onContinue,
}: BootAuthScreenProps): React.JSX.Element => (
	<ScreenShell
		description="A placeholder for Supabase auth session restore and sign-in. No API key or workspace id is bundled in this client."
		eyebrow="Boot"
		title="Switchbord mobile"
	>
		<View style={styles.stack}>
			<Text style={styles.body}>
				The native operator inbox starts by restoring the operator session, then
				loads workspaces from the backend.
			</Text>
			<Pressable
				accessibilityRole="button"
				onPress={onContinue}
				style={styles.button}
			>
				<Text style={styles.buttonText}>Continue to workspace picker</Text>
			</Pressable>
		</View>
	</ScreenShell>
);

const styles = StyleSheet.create({
	body: {
		color: "#334155",
		fontSize: 16,
		lineHeight: 24,
	},
	button: {
		alignItems: "center",
		backgroundColor: "#2563eb",
		borderRadius: 14,
		paddingHorizontal: 16,
		paddingVertical: 14,
	},
	buttonText: {
		color: "#ffffff",
		fontSize: 16,
		fontWeight: "700",
	},
	stack: {
		gap: 16,
	},
});
