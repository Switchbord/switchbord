import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import Link from "next/link";

const modules = [
	"Inbox and operator workflows",
	"Contacts and subscriber state",
	"Template registry and validation",
	"Campaign dispatch and throughput shaping",
	"Journey triggers and automation runs",
	"Webhook-first provider control plane",
	"Mintlify docs and Storybook-driven UI",
];

const Page = () => (
	<div className="min-h-screen bg-background text-foreground">
		<div className="mx-auto flex max-w-6xl flex-col gap-10 px-6 py-16">
			<div className="space-y-6">
				<div className="inline-flex rounded-full border px-3 py-1 text-sm text-muted-foreground">
					Open-source WhatsApp operations platform
				</div>
				<div className="max-w-3xl space-y-4">
					<h1 className="text-5xl font-semibold tracking-tight">
						A forward-only Charles replacement built around provider control,
						not SaaS dependency.
					</h1>
					<p className="text-lg text-muted-foreground">
						This repo is designed for self-hosted WhatsApp operations: inbox,
						templates, campaigns, journeys, compatibility APIs, docs, and a
						webhook-first control plane.
					</p>
				</div>
				<div className="flex flex-wrap gap-3">
					<Button asChild size="lg">
						<Link href="http://localhost:3000/sign-in">Sign in</Link>
					</Button>
					<Button asChild size="lg" variant="secondary">
						<Link href="http://localhost:3000/sign-up">Sign up</Link>
					</Button>
					<Button asChild size="lg" variant="outline">
						<Link href="http://localhost:3004">Read docs</Link>
					</Button>
				</div>
			</div>

			<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
				{modules.map((module) => (
					<Card key={module}>
						<CardHeader>
							<CardTitle className="text-base">{module}</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Implemented as a typed monorepo slice with Storybook, docs, and a
							migration-oriented roadmap.
						</CardContent>
					</Card>
				))}
			</div>
		</div>
	</div>
);

export default Page;
