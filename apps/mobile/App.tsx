import { StatusBar } from "expo-status-bar";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { parseMobileConfig } from "./src/config/mobile-config";
import {
	initialMobileRoute,
	type MobileRouteState,
	transitionMobileRoute,
} from "./src/navigation/mobile-routes";
import {
	BootAuthScreen,
	ConversationThreadScreen,
	InboxListScreen,
	SettingsDiagnosticsScreen,
	WorkspacePickerScreen,
} from "./src/screens";
import {
	createEmptyMobileState,
	getActiveConversation,
	type MobileState,
	selectConversation,
	selectWorkspace,
	setSessionReady,
} from "./src/state/mobile-state";

const getPreviousRoute = (route: MobileRouteState): MobileRouteState => {
	if (route.name === "settings" && route.workspaceId) {
		return { name: "inbox", workspaceId: route.workspaceId };
	}

	if (route.name === "settings") {
		return { name: "workspace-picker" };
	}

	return route;
};

export default function App(): React.JSX.Element {
	const config = useMemo(
		() =>
			parseMobileConfig({
				EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
			}),
		[],
	);
	const [route, setRoute] = useState<MobileRouteState>(initialMobileRoute);
	const [lastNonSettingsRoute, setLastNonSettingsRoute] =
		useState<MobileRouteState>(initialMobileRoute);
	const [state, setState] = useState<MobileState>(() =>
		setSessionReady(createEmptyMobileState(), "Mobile operator"),
	);

	const activeConversation = getActiveConversation(state);

	const openSettings = () => {
		setLastNonSettingsRoute(route);
		setRoute(transitionMobileRoute(route, { type: "OPEN_SETTINGS" }));
	};

	return (
		<View style={styles.root}>
			{route.name === "boot" ? (
				<BootAuthScreen
					onContinue={() =>
						setRoute(transitionMobileRoute(route, { type: "AUTH_READY" }))
					}
				/>
			) : null}

			{route.name === "workspace-picker" ? (
				<WorkspacePickerScreen
					onOpenSettings={openSettings}
					onSelectWorkspace={(workspace) => {
						setState((current) => selectWorkspace(current, workspace, []));
						setRoute(
							transitionMobileRoute(route, {
								type: "WORKSPACE_SELECTED",
								workspaceId: workspace.id,
							}),
						);
					}}
					workspaces={state.workspaces}
				/>
			) : null}

			{route.name === "inbox" && state.selectedWorkspace ? (
				<InboxListScreen
					conversations={state.conversations}
					onOpenSettings={openSettings}
					onSelectConversation={(conversationId) => {
						setState((current) => selectConversation(current, conversationId));
						setRoute(
							transitionMobileRoute(route, {
								type: "CONVERSATION_SELECTED",
								conversationId,
							}),
						);
					}}
					workspace={state.selectedWorkspace}
				/>
			) : null}

			{route.name === "conversation" && activeConversation ? (
				<ConversationThreadScreen
					conversation={activeConversation}
					onBackToInbox={() =>
						setRoute(transitionMobileRoute(route, { type: "BACK_TO_INBOX" }))
					}
					onOpenSettings={openSettings}
				/>
			) : null}

			{route.name === "settings" ? (
				<SettingsDiagnosticsScreen
					diagnostics={config.diagnostics}
					onBack={() => setRoute(getPreviousRoute(lastNonSettingsRoute))}
					onSignOut={() => {
						setState(createEmptyMobileState());
						setRoute(transitionMobileRoute(route, { type: "SIGN_OUT" }));
					}}
				/>
			) : null}
			<StatusBar style="dark" />
		</View>
	);
}

const styles = StyleSheet.create({
	root: {
		backgroundColor: "#f8fafc",
		flex: 1,
	},
});
