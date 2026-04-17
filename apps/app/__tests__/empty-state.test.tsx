import { EmptyState } from "@repo/design-system/components/empty-state";
import { render, screen } from "@testing-library/react";
import { Inbox } from "lucide-react";
import { expect, test, vi } from "vitest";

vi.mock("next/link", () => ({
	default: ({
		children,
		href,
		...rest
	}: {
		children: React.ReactNode;
		href: string;
	}) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));

test("EmptyState renders title, description and primary action", () => {
	render(
		<EmptyState
			icon={Inbox}
			title="No conversations yet"
			description="Inbound WhatsApp messages will appear here."
			action={{ label: "Compose", href: "/inbox/new" }}
		/>,
	);

	expect(
		screen.getByRole("heading", { name: "No conversations yet" }),
	).toBeDefined();
	expect(
		screen.getByText("Inbound WhatsApp messages will appear here."),
	).toBeDefined();
	expect(screen.getByRole("link", { name: "Compose" })).toBeDefined();
});
