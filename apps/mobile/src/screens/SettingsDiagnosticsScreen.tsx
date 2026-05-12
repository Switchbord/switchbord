import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileConfigDiagnostics } from "../config/mobile-config";
import { ScreenShell } from "./ScreenShell";

export type SettingsDiagnosticsScreenProps = {
	readonly diagnostics: MobileConfigDiagnostics;
	readonly onBack: () => void;
	readonly onSignOut: () => void;
};

export const SettingsDiagnosticsScreen = ({
	diagnostics,
	onBack,
	onSignOut,
}: SettingsDiagnosticsScreenProps): React.JSX.Element => (
	<ScreenShell
		description="Only public URL configuration is shown here. Secrets, service-role keys, and workspace ids are not required by the static mobile bundle."
		eyebrow="Settings"
		title="Diagnostics"
	>
		<View style={styles.stack}>
			<DiagnosticRow
				label="Supabase URL"
				value={diagnostics.publicSupabaseUrlStatus}
			/>
			<DiagnosticRow
				label="Can attempt network requests"
				value={diagnostics.canAttemptNetworkRequests ? "yes" : "no"}
			/>
			<DiagnosticRow
				label="Requires API key"
				value={diagnostics.requiresApiKey ? "yes" : "no"}
			/>
			<DiagnosticRow
				label="Requires service-role key"
				value={diagnostics.requiresServiceRoleKey ? "yes" : "no"}
			/>
			<DiagnosticRow
				label="Requires bundled workspace id"
				value={diagnostics.requiresWorkspaceId ? "yes" : "no"}
			/>
			{[...diagnostics.issues, ...diagnostics.securityWarnings].map((issue) => (
				<Text key={issue} style={styles.warning}>
					{issue}
				</Text>
			))}
			<View style={styles.actions}>
				<Pressable
					accessibilityRole="button"
					onPress={onBack}
					style={styles.secondaryButton}
				>
					<Text style={styles.secondaryButtonText}>Back</Text>
				</Pressable>
				<Pressable
					accessibilityRole="button"
					onPress={onSignOut}
					style={styles.dangerButton}
				>
					<Text style={styles.dangerButtonText}>Sign out placeholder</Text>
				</Pressable>
			</View>
		</View>
	</ScreenShell>
);

const DiagnosticRow = ({
	label,
	value,
}: {
	readonly label: string;
	readonly value: string;
}): React.JSX.Element => (
	<View style={styles.row}>
		<Text style={styles.rowLabel}>{label}</Text>
		<Text style={styles.rowValue}>{value}</Text>
	</View>
);

const styles = StyleSheet.create({
	actions: {
		gap: 10,
	},
	dangerButton: {
		alignItems: "center",
		backgroundColor: "#fee2e2",
		borderRadius: 14,
		paddingHorizontal: 12,
		paddingVertical: 14,
	},
	dangerButtonText: {
		color: "#b91c1c",
		fontSize: 15,
		fontWeight: "700",
	},
	row: {
		alignItems: "center",
		borderBottomColor: "#e2e8f0",
		borderBottomWidth: 1,
		flexDirection: "row",
		justifyContent: "space-between",
		paddingVertical: 10,
	},
	rowLabel: {
		color: "#334155",
		fontSize: 15,
	},
	rowValue: {
		color: "#0f172a",
		fontSize: 15,
		fontWeight: "700",
	},
	secondaryButton: {
		alignItems: "center",
		borderColor: "#2563eb",
		borderRadius: 14,
		borderWidth: 1,
		paddingHorizontal: 12,
		paddingVertical: 14,
	},
	secondaryButtonText: {
		color: "#2563eb",
		fontSize: 15,
		fontWeight: "700",
	},
	stack: {
		gap: 8,
	},
	warning: {
		backgroundColor: "#fef3c7",
		borderRadius: 12,
		color: "#92400e",
		fontSize: 14,
		lineHeight: 20,
		padding: 10,
	},
});
