"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	ArrowLeftIcon,
	KeyRoundIcon,
	PlusCircleIcon,
	RepeatIcon,
} from "lucide-react";
import { useState } from "react";
import { isEmbeddedSignupEnabled } from "@/lib/embedded-signup-flags";
import { EmbeddedSignupCard } from "./embedded-signup-card";
import { WelcomeWizard } from "./welcome-wizard";

interface OnboardingPathChooserProps {
	readonly demoMode: boolean;
	readonly webhookUrl: string;
	readonly workspaceId: string;
}

type Selection = "byok" | "onboard" | "migrate";

const OPTIONS: ReadonlyArray<{
	readonly value: Selection;
	readonly title: string;
	readonly description: string;
	readonly Icon: typeof KeyRoundIcon;
}> = [
	{
		value: "onboard",
		title: "Onboard with us",
		description:
			"Connect WhatsApp through Meta sign-in. Register a new number — no token needed.",
		Icon: PlusCircleIcon,
	},
	{
		value: "migrate",
		title: "Migrate existing WhatsApp account",
		description:
			"Move a number already registered with WhatsApp Business over to us.",
		Icon: RepeatIcon,
	},
	{
		value: "byok",
		title: "Bring your own token",
		description:
			"Self-hosted / advanced: paste your own Meta access token and configure manually.",
		Icon: KeyRoundIcon,
	},
];

/**
 * Top-level onboarding entry point.
 *
 * When the Embedded Signup feature flag is OFF, this renders the existing
 * manual <WelcomeWizard> directly — the manual (bring-your-own-token) path is
 * always available and unchanged.
 *
 * When the flag is ON, it presents a 3-path chooser. Selecting "Bring your own
 * token" reveals the same <WelcomeWizard>; the other two render
 * <EmbeddedSignupCard> with the matching default path.
 */
export const OnboardingPathChooser = ({
	demoMode,
	webhookUrl,
	workspaceId,
}: OnboardingPathChooserProps) => {
	const enabled = isEmbeddedSignupEnabled();
	const [selection, setSelection] = useState<Selection | null>(null);

	if (!enabled) {
		return (
			<WelcomeWizard
				demoMode={demoMode}
				webhookUrl={webhookUrl}
				workspaceId={workspaceId}
			/>
		);
	}

	if (selection === "byok") {
		return (
			<div className="flex flex-col gap-4">
				<div>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => setSelection(null)}
					>
						<ArrowLeftIcon className="size-4" />
						Choose a different method
					</Button>
				</div>
				<WelcomeWizard
					demoMode={demoMode}
					webhookUrl={webhookUrl}
					workspaceId={workspaceId}
				/>
			</div>
		);
	}

	if (selection === "onboard" || selection === "migrate") {
		return (
			<div className="flex flex-col gap-4">
				<div>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => setSelection(null)}
					>
						<ArrowLeftIcon className="size-4" />
						Choose a different method
					</Button>
				</div>
				<EmbeddedSignupCard workspaceId={workspaceId} defaultPath={selection} />
			</div>
		);
	}

	return (
		<div className="grid gap-4 md:grid-cols-3">
			{OPTIONS.map(({ value, title, description, Icon }) => (
				<Card
					key={value}
					className="flex flex-col justify-between transition-colors hover:border-primary/50"
				>
					<CardHeader>
						<Icon className="size-6 text-primary" />
						<CardTitle>{title}</CardTitle>
						<CardDescription>{description}</CardDescription>
					</CardHeader>
					<CardContent>
						<Button
							type="button"
							className="w-full"
							variant={value === "byok" ? "outline" : "default"}
							onClick={() => setSelection(value)}
						>
							{value === "byok" ? "Use manual setup" : "Get started"}
						</Button>
					</CardContent>
				</Card>
			))}
		</div>
	);
};
