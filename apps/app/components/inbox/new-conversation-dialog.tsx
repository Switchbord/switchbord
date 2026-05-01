"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Separator } from "@repo/design-system/components/ui/separator";
import type { Contact, Conversation } from "@repo/domain";
import { MessageSquarePlusIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

type ContactSearchResponse = {
	contacts?: Contact[];
	totalCount?: number;
};

type ContactCreateResponse = {
	contact?: Contact;
	error?: string;
};

type StartConversationResponse = {
	mode?: "created" | "existing";
	conversation?: Conversation;
	error?: string;
};

type NewConversationDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConversationReady: (conversation: Conversation) => void;
};

const formatContactLine = (contact: Contact) =>
	[contact.phoneNumber, contact.email].filter(Boolean).join(" · ");

export const NewConversationDialog = ({
	open,
	onOpenChange,
	onConversationReady,
}: NewConversationDialogProps) => {
	const t = useTranslations("inbox.newConversation");
	const [query, setQuery] = useState("");
	const [contacts, setContacts] = useState<Contact[]>([]);
	const [isSearching, setIsSearching] = useState(false);
	const [selectedContactId, setSelectedContactId] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [phoneE164, setPhoneE164] = useState("");
	const [isCreatingContact, setIsCreatingContact] = useState(false);
	const [isStarting, setIsStarting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const selectedContact = useMemo(
		() => contacts.find((contact) => contact.id === selectedContactId) ?? null,
		[contacts, selectedContactId],
	);

	useEffect(() => {
		if (!open) {
			setQuery("");
			setContacts([]);
			setSelectedContactId("");
			setDisplayName("");
			setPhoneE164("");
			setError(null);
			return;
		}

		const trimmed = query.trim();
		if (trimmed.length < 2) {
			setContacts([]);
			setSelectedContactId("");
			return;
		}

		const controller = new AbortController();
		const timer = setTimeout(() => {
			setIsSearching(true);
			const params = new URLSearchParams({ search: trimmed, limit: "8" });
			fetch(`/api/contacts?${params.toString()}`, {
				cache: "no-store",
				signal: controller.signal,
			})
				.then(async (response) => {
					if (!response.ok) {
						throw new Error(`contact_search_failed_${response.status}`);
					}
					return (await response.json()) as ContactSearchResponse;
				})
				.then((body) => {
					setContacts(body.contacts ?? []);
				})
				.catch((err) => {
					if (err instanceof DOMException && err.name === "AbortError") {
						return;
					}
					setError(t("errors.search"));
				})
				.finally(() => setIsSearching(false));
		}, 250);

		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [open, query, t]);

	const startConversation = async (contactId: string) => {
		setIsStarting(true);
		setError(null);
		try {
			const response = await fetch("/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId }),
			});
			const body = (await response
				.json()
				.catch(() => ({}))) as StartConversationResponse;
			if (!response.ok || !body.conversation) {
				throw new Error(body.error ?? "conversation_start_failed");
			}
			onConversationReady(body.conversation);
			onOpenChange(false);
		} catch (err) {
			setError(
				err instanceof Error && err.message === "channel_not_found"
					? t("errors.channelNotFound")
					: t("errors.start"),
			);
		} finally {
			setIsStarting(false);
		}
	};

	const handleCreateAndStart = async () => {
		const name = displayName.trim();
		const phone = phoneE164.trim();
		if (!name) {
			setError(t("errors.enterName"));
			return;
		}
		if (!E164_REGEX.test(phone)) {
			setError(t("errors.enterPhone"));
			return;
		}

		setIsCreatingContact(true);
		setError(null);
		try {
			const response = await fetch("/api/contacts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ displayName: name, phoneE164: phone }),
			});
			const body = (await response
				.json()
				.catch(() => ({}))) as ContactCreateResponse;
			if (!response.ok || !body.contact) {
				throw new Error(body.error ?? "contact_create_failed");
			}
			await startConversation(body.contact.id);
		} catch (err) {
			setError(
				err instanceof Error && err.message === "contact_phone_duplicate"
					? t("errors.duplicatePhone")
					: t("errors.create"),
			);
		} finally {
			setIsCreatingContact(false);
		}
	};

	const busy = isStarting || isCreatingContact;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{t("title")}</DialogTitle>
					<DialogDescription>{t("description")}</DialogDescription>
				</DialogHeader>

				<div className="space-y-5">
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="new-message-contact-search">
								{t("findContact")}
							</FieldLabel>
							<div className="relative">
								<SearchIcon className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 size-4 text-muted-foreground" />
								<Input
									id="new-message-contact-search"
									className="pl-9"
									placeholder={t("searchPlaceholder")}
									value={query}
									onChange={(event) => setQuery(event.target.value)}
									disabled={busy}
								/>
							</div>
							<FieldDescription>{t("searchDescription")}</FieldDescription>
						</Field>
					</FieldGroup>

					<div className="rounded-xl border border-border/70">
						{isSearching ? (
							<div className="p-4 text-sm text-muted-foreground">
								{t("searching")}
							</div>
						) : contacts.length > 0 ? (
							<div className="max-h-52 overflow-y-auto py-1">
								{contacts.map((contact) => {
									const selected = contact.id === selectedContactId;
									return (
										<button
											key={contact.id}
											type="button"
											className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/50 data-[selected=true]:bg-emerald-50 dark:data-[selected=true]:bg-emerald-950/30"
											data-selected={selected}
											onClick={() => setSelectedContactId(contact.id)}
										>
											<div className="min-w-0">
												<div className="truncate text-sm font-medium">
													{contact.name}
												</div>
												<div className="truncate text-xs text-muted-foreground">
													{formatContactLine(contact)}
												</div>
											</div>
											<Badge variant={selected ? "default" : "outline"}>
												{selected ? t("selected") : contact.subscriberStatus}
											</Badge>
										</button>
									);
								})}
							</div>
						) : (
							<div className="p-4 text-sm text-muted-foreground">
								{query.trim().length >= 2 ? t("noMatching") : t("typeToSearch")}
							</div>
						)}
					</div>

					<Separator />

					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="new-message-contact-name">
								{t("createContact")}
							</FieldLabel>
							<Input
								id="new-message-contact-name"
								placeholder="Jane Smith"
								value={displayName}
								onChange={(event) => setDisplayName(event.target.value)}
								disabled={busy}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="new-message-contact-phone">
								{t("phoneLabel")}
							</FieldLabel>
							<Input
								id="new-message-contact-phone"
								placeholder="+15551234567"
								value={phoneE164}
								onChange={(event) => setPhoneE164(event.target.value)}
								disabled={busy}
							/>
						</Field>
						{error ? <FieldError>{error}</FieldError> : null}
					</FieldGroup>
				</div>

				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
						disabled={busy}
					>
						{t("cancel")}
					</Button>
					<Button
						variant="outline"
						onClick={handleCreateAndStart}
						disabled={busy || !displayName.trim() || !phoneE164.trim()}
					>
						<PlusIcon data-icon="inline-start" />
						{t("createAndOpen")}
					</Button>
					<Button
						onClick={() =>
							selectedContact && startConversation(selectedContact.id)
						}
						disabled={busy || !selectedContact}
					>
						<MessageSquarePlusIcon data-icon="inline-start" />
						{t("openThread")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
