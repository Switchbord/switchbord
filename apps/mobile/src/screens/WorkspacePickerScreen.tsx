import type { WorkspaceContext } from "@repo/domain";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ScreenShell } from "./ScreenShell";

export type WorkspacePickerScreenProps = {
	readonly workspaces: readonly WorkspaceContext[];
	readonly onSelectWorkspace: (workspace: WorkspaceContext) => void;
	readonly onOpenSettings: () => void;
};

export const WorkspacePickerScreen = ({
	workspaces,
	onSelectWorkspace,
	onOpenSettings,
}: WorkspacePickerScreenProps): React.JSX.Element => (
	<ScreenShell
		description="Workspace ids are selected after auth from runtime data. The static mobile bundle keeps this empty until the backend is wired."
		eyebrow="Workspace"
		title="Choose a workspace"
	>
		<View style={styles.stack}>
			{workspaces.length === 0 ? (
				<Text style={styles.body}>No workspaces loaded yet.</Text>
			) : (
				workspaces.map((workspace) => (
					<Pressable
						accessibilityRole="button"
						key={workspace.id}
						onPress={() => onSelectWorkspace(workspace)}
						style={styles.row}
					>
						<Text style={styles.workspaceName}>{workspace.name}</Text>
						<Text style={styles.workspaceMeta}>
							{workspace.slug} · {workspace.timezone}
						</Text>
					</Pressable>
				))
			)}
			<Pressable
				accessibilityRole="button"
				onPress={onOpenSettings}
				style={styles.secondaryButton}
			>
				<Text style={styles.secondaryButtonText}>Open diagnostics</Text>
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
	row: {
		backgroundColor: "#f8fafc",
		borderColor: "#dbe4ee",
		borderRadius: 14,
		borderWidth: 1,
		gap: 4,
		padding: 14,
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
	workspaceMeta: {
		color: "#64748b",
		fontSize: 13,
	},
	workspaceName: {
		color: "#0f172a",
		fontSize: 17,
		fontWeight: "700",
	},
});
