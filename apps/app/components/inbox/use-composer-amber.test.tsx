import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useComposerAmber } from "./use-composer-amber";

// Minimal harness that reproduces the workspace's composer + amber wiring:
//   - a draft string (the composer's text),
//   - the never-overwrite "seed" path that only writes when empty and then
//     marks amber,
//   - the operator-edit path that clears amber.
const Harness = ({ conversationId }: { conversationId: string | null }) => {
	const [draft, setDraft] = useState("");
	const { isAmber, markAmber, clearAmber } = useComposerAmber({
		conversationId,
		draftText: draft,
	});

	// Mirrors inbox-workspace seed: NEVER overwrites existing operator text.
	const seedDraft = (text: string) => {
		if (!conversationId) return;
		if (draft.trim()) return; // never-overwrite invariant
		setDraft(text);
		markAmber(conversationId);
	};

	const operatorEdit = (text: string) => {
		setDraft(text);
		clearAmber();
	};

	return (
		<div>
			<output data-testid="amber">{isAmber ? "amber" : "standard"}</output>
			<output data-testid="draft">{draft}</output>
			<button
				type="button"
				onClick={() => seedDraft("Generated GB-Agent reply")}
			>
				seed
			</button>
			<button type="button" onClick={() => operatorEdit("operator typed")}>
				edit
			</button>
			<button type="button" onClick={() => setDraft("preexisting")}>
				prefill
			</button>
			<button type="button" onClick={() => operatorEdit("")}>
				send
			</button>
		</div>
	);
};

const click = (root: HTMLElement, text: string) => {
	const btn = Array.from(root.querySelectorAll("button")).find(
		(b) => b.textContent === text,
	);
	if (!btn) throw new Error(`button ${text} not found`);
	act(() => {
		btn.click();
	});
};

describe("useComposerAmber", () => {
	afterEach(() => cleanup());

	it("inserts the draft and turns the composer amber", () => {
		const { container, getByTestId } = render(
			<Harness conversationId="conv-1" />,
		);
		expect(getByTestId("amber").textContent).toBe("standard");
		click(container, "seed");
		expect(getByTestId("draft").textContent).toBe("Generated GB-Agent reply");
		expect(getByTestId("amber").textContent).toBe("amber");
	});

	it("clears amber on the first operator edit", () => {
		const { container, getByTestId } = render(
			<Harness conversationId="conv-1" />,
		);
		click(container, "seed");
		expect(getByTestId("amber").textContent).toBe("amber");
		click(container, "edit");
		expect(getByTestId("draft").textContent).toBe("operator typed");
		expect(getByTestId("amber").textContent).toBe("standard");
	});

	it("never overwrites operator text and stays standard when composer is non-empty", () => {
		const { container, getByTestId } = render(
			<Harness conversationId="conv-1" />,
		);
		click(container, "prefill");
		expect(getByTestId("draft").textContent).toBe("preexisting");
		// Seed attempt with existing text is a no-op (never-overwrite invariant).
		click(container, "seed");
		expect(getByTestId("draft").textContent).toBe("preexisting");
		expect(getByTestId("amber").textContent).toBe("standard");
	});

	it("retires amber once the composer becomes empty (sent/cleared)", () => {
		const { container, getByTestId } = render(
			<Harness conversationId="conv-1" />,
		);
		click(container, "seed");
		expect(getByTestId("amber").textContent).toBe("amber");
		click(container, "send");
		expect(getByTestId("draft").textContent).toBe("");
		expect(getByTestId("amber").textContent).toBe("standard");
	});

	it("does not carry amber across conversations", () => {
		const { container, getByTestId, rerender } = render(
			<Harness conversationId="conv-1" />,
		);
		click(container, "seed");
		expect(getByTestId("amber").textContent).toBe("amber");
		// Switching conversations: the amber key no longer matches.
		rerender(<Harness conversationId="conv-2" />);
		expect(getByTestId("amber").textContent).toBe("standard");
	});
});
