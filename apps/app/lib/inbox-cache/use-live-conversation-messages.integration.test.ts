// BORD-780 P2-A AC #7 integration test: skipped under fake-indexeddb.
//
// The acceptance criterion is "thread pane re-renders on synthetic
// Dexie mutation." We have three layers of coverage:
//
//   1. `memory-store-subscriptions.test.ts` — proves the observer
//      contract end-to-end against the memory store's synchronous
//      notifier. Validates the React-state propagation path.
//   2. `use-live-conversation-messages.test.ts` — proves the React
//      hook itself (loading→hit/miss transitions, unsubscribe-on-
//      unmount, legacy-store fallback, rAF coalesce, scope isolation).
//   3. `dexie-store.test.ts` (the `subscribeToConversationMessages`
//      block) — proves the Dexie store's `liveQuery` subscription
//      fires its initial emit. Documents that fake-indexeddb's
//      observability middleware does NOT reliably fire post-write
//      emits, with a fallback assertion that the WRITE landed in
//      the store regardless.
//
// A true end-to-end "synthetic Dexie write → React renderer update"
// test requires a real browser (Chrome / Safari / Firefox / Edge),
// where Dexie's observability middleware hooks into IDB mutation
// events reliably. In fake-indexeddb, the liveQuery observable's
// post-write `next` callback often does NOT fire, so the React
// effect's onChange handler is never invoked — even though the
// underlying data is correctly stored.
//
// AC #7 is therefore covered in Vercel preview dogfood (Tasks 10 + 11
// in `docs/plans/2026-05-24-bord-780-dexie-livequery.md`) rather than
// in CI tests.

import { describe, it } from "vitest";

describe("useLiveConversationMessages (Dexie integration — BORD-780 AC #7)", () => {
	it.skip("hook reflects post-write Dexie state — requires real IDB (see Vercel preview dogfood)", () => {
		/* Skipped — see file header. */
	});
});
