"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@repo/design-system/components/ui/empty";
import { Input } from "@repo/design-system/components/ui/input";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import {
	Tabs,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type { Contact } from "@repo/domain";
import {
	ContactRoundIcon,
	MailIcon,
	MessageSquareIcon,
	NotebookPenIcon,
	PhoneIcon,
	ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";

const formatCurrency = (value: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 0,
	}).format(value);

const formatDateTime = (value: string | undefined) =>
	value ? new Date(value).toLocaleString() : "No activity";

const subscriberVariant = (status: Contact["subscriberStatus"]) => {
	switch (status) {
		case "subscribed":
			return "secondary";
		case "blocked":
			return "destructive";
		case "unsubscribed":
			return "outline";
		case "pending":
			return "outline";
		default:
			return "outline";
	}
};

const subscriberFilters = [
	{ label: "All", value: "all" },
	{ label: "Subscribed", value: "subscribed" },
	{ label: "Pending", value: "pending" },
	{ label: "Unsubscribed", value: "unsubscribed" },
	{ label: "Blocked", value: "blocked" },
] as const;

type SubscriberFilter = (typeof subscriberFilters)[number]["value"];

const metricValueClassName = "text-2xl font-semibold tracking-tight";

export const ContactsWorkspace = ({
	initialContacts,
}: {
	initialContacts: Contact[];
}) => {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<SubscriberFilter>("all");
	const [selectedId, setSelectedId] = useState(initialContacts[0]?.id ?? "");
	const deferredQuery = useDeferredValue(query);

	const filteredContacts = useMemo(() => {
		const normalizedQuery = deferredQuery.trim().toLowerCase();

		return initialContacts.filter((contact) => {
			if (statusFilter !== "all" && contact.subscriberStatus !== statusFilter) {
				return false;
			}

			if (!normalizedQuery) {
				return true;
			}

			return [
				contact.name,
				contact.externalReferenceId,
				contact.phoneNumber,
				contact.email,
				contact.locale,
				...contact.tags.map(({ label }) => label),
			]
				.filter(Boolean)
				.join(" ")
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [deferredQuery, initialContacts, statusFilter]);

	const selectedContact =
		filteredContacts.find((contact) => contact.id === selectedId) ??
		filteredContacts[0] ??
		null;

	const subscribedCount = initialContacts.filter(
		({ subscriberStatus }) => subscriberStatus === "subscribed",
	).length;
	const blockedCount = initialContacts.filter(
		({ subscriberStatus }) => subscriberStatus === "blocked",
	).length;
	const averageLifetimeValue =
		initialContacts.reduce(
			($total, { lifetimeValue }) => $total + lifetimeValue,
			0,
		) / Math.max(initialContacts.length, 1);

	return (
		<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
			<div className="flex flex-col gap-6">
				<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Total contacts</CardDescription>
							<CardTitle className={metricValueClassName}>
								{initialContacts.length}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Unified contact ledger across inbox, campaigns, and journeys.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Subscribed</CardDescription>
							<CardTitle className={metricValueClassName}>
								{Math.round(
									(subscribedCount / Math.max(initialContacts.length, 1)) * 100,
								)}
								%
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							{subscribedCount} contacts are currently eligible for standard
							sends.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Suppressed</CardDescription>
							<CardTitle className={metricValueClassName}>
								{blockedCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Blocked contacts must stay out of campaign and journey sends.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Average LTV</CardDescription>
							<CardTitle className={metricValueClassName}>
								{formatCurrency(averageLifetimeValue)}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Useful for deciding escalation and retention playbooks.
						</CardContent>
					</Card>
				</div>

				<Card className="border-border/70">
					<CardHeader className="gap-4">
						<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
							<div className="flex flex-col gap-1">
								<CardTitle>Contact ledger</CardTitle>
								<CardDescription>
									Search by person, source reference, locale, or tag and inspect
									the current subscriber state.
								</CardDescription>
							</div>
							<Input
								className="w-full lg:max-w-sm"
								onChange={(event) => setQuery(event.target.value)}
								placeholder="Search contacts, phones, tags, or Twenty IDs"
								value={query}
							/>
						</div>
						<Tabs
							onValueChange={(value) =>
								setStatusFilter(value as SubscriberFilter)
							}
							value={statusFilter}
						>
							<TabsList>
								{subscriberFilters.map((filter) => (
									<TabsTrigger key={filter.value} value={filter.value}>
										{filter.label}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>
					</CardHeader>
					<CardContent>
						{filteredContacts.length === 0 ? (
							<Empty>
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<ContactRoundIcon />
									</EmptyMedia>
									<EmptyTitle>No contacts match this view</EmptyTitle>
									<EmptyDescription>
										Adjust the search query or subscriber-state filter to bring
										matching contacts back into scope.
									</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Contact</TableHead>
										<TableHead>Status</TableHead>
										<TableHead>Locale</TableHead>
										<TableHead>Orders</TableHead>
										<TableHead>LTV</TableHead>
										<TableHead>Last inbound</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{filteredContacts.map((contact) => (
										<TableRow
											className="cursor-pointer"
											data-state={
												selectedContact?.id === contact.id
													? "selected"
													: undefined
											}
											key={contact.id}
											onClick={() => setSelectedId(contact.id)}
										>
											<TableCell>
												<div className="flex flex-col gap-1">
													<div className="font-medium">{contact.name}</div>
													<div className="text-xs text-muted-foreground">
														{contact.externalReferenceId}
													</div>
												</div>
											</TableCell>
											<TableCell>
												<Badge
													variant={subscriberVariant(contact.subscriberStatus)}
												>
													{contact.subscriberStatus}
												</Badge>
											</TableCell>
											<TableCell>{contact.locale}</TableCell>
											<TableCell>{contact.totalOrders}</TableCell>
											<TableCell>
												{formatCurrency(contact.lifetimeValue)}
											</TableCell>
											<TableCell>
												{formatDateTime(contact.lastInboundAt)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</CardContent>
				</Card>
			</div>

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-start justify-between gap-3">
						<div className="flex flex-col gap-1">
							<CardDescription>Selected contact</CardDescription>
							<CardTitle>
								{selectedContact?.name ?? "No contact selected"}
							</CardTitle>
						</div>
						{selectedContact ? (
							<Badge
								variant={subscriberVariant(selectedContact.subscriberStatus)}
							>
								{selectedContact.subscriberStatus}
							</Badge>
						) : null}
					</div>
					{selectedContact ? (
						<div className="flex flex-wrap gap-2">
							<Button asChild size="sm">
								<Link href="/inbox">
									<MessageSquareIcon data-icon="inline-start" />
									Open inbox
								</Link>
							</Button>
							<Button asChild size="sm" variant="outline">
								<a href={`tel:${selectedContact.phoneNumber}`}>
									<PhoneIcon data-icon="inline-start" />
									Call record
								</a>
							</Button>
						</div>
					) : null}
				</CardHeader>
				<CardContent>
					{selectedContact ? (
						<div className="flex flex-col gap-6">
							<div className="grid gap-3 rounded-xl border border-border/70 bg-muted/20 p-4">
								<div className="flex items-center gap-2 text-sm">
									<PhoneIcon className="size-4 text-muted-foreground" />
									<span>{selectedContact.phoneNumber}</span>
								</div>
								<div className="flex items-center gap-2 text-sm">
									<MailIcon className="size-4 text-muted-foreground" />
									<span>{selectedContact.email ?? "No email on file"}</span>
								</div>
								<div className="flex items-center gap-2 text-sm">
									<ShieldCheckIcon className="size-4 text-muted-foreground" />
									<span>Locale {selectedContact.locale}</span>
								</div>
							</div>

							<div className="grid gap-3 sm:grid-cols-2">
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Orders
									</div>
									<div className="mt-2 text-2xl font-semibold">
										{selectedContact.totalOrders}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Lifetime value
									</div>
									<div className="mt-2 text-2xl font-semibold">
										{formatCurrency(selectedContact.lifetimeValue)}
									</div>
								</div>
							</div>

							<div className="flex flex-col gap-3">
								<div className="text-sm font-medium">Tags</div>
								<div className="flex flex-wrap gap-2">
									{selectedContact.tags.length > 0 ? (
										selectedContact.tags.map((tag) => (
											<Badge key={tag.id} variant="outline">
												{tag.label}
											</Badge>
										))
									) : (
										<Badge variant="outline">No tags yet</Badge>
									)}
								</div>
							</div>

							<Separator />

							<div className="flex flex-col gap-3">
								<div className="flex items-center gap-2 text-sm font-medium">
									<NotebookPenIcon className="size-4 text-muted-foreground" />
									Internal notes
								</div>
								<div className="flex flex-col gap-3">
									{selectedContact.notes.length > 0 ? (
										selectedContact.notes.map((note) => (
											<div
												className="rounded-xl border border-border/70 p-4"
												key={note.id}
											>
												<div className="flex items-center justify-between gap-3">
													<div className="font-medium">{note.authorName}</div>
													<div className="text-xs text-muted-foreground">
														{new Date(note.createdAt).toLocaleString()}
													</div>
												</div>
												<p className="mt-2 text-sm text-muted-foreground">
													{note.body}
												</p>
											</div>
										))
									) : (
										<Empty className="p-6">
											<EmptyContent>
												<EmptyHeader>
													<EmptyTitle>No notes captured</EmptyTitle>
													<EmptyDescription>
														Notes from inbox handling and migrations will
														surface here once operator writes are enabled.
													</EmptyDescription>
												</EmptyHeader>
											</EmptyContent>
										</Empty>
									)}
								</div>
							</div>

							<div className="rounded-xl border border-border/70 bg-muted/20 p-4 text-sm text-muted-foreground">
								Last inbound: {formatDateTime(selectedContact.lastInboundAt)}
								<br />
								Last outbound: {formatDateTime(selectedContact.lastOutboundAt)}
								<br />
								Twenty reference: {selectedContact.externalReferenceId}
							</div>
						</div>
					) : (
						<Empty className="min-h-[420px]">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<ContactRoundIcon />
								</EmptyMedia>
								<EmptyTitle>No contact selected</EmptyTitle>
								<EmptyDescription>
									Pick a contact from the ledger to inspect profile data,
									subscriber state, and operator notes.
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
				</CardContent>
			</Card>
		</div>
	);
};
