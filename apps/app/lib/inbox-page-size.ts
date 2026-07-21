// Shared between the /inbox server page (SSR fetch size) and the client
// inbox workspace (load-more arming). Lives in a plain module — NOT inside
// the "use client" inbox-workspace bundle — because the server component
// cannot read plain values through a client-reference proxy.
//
// The SSR fetch size and the client's "was the initial page exactly full?"
// comparison MUST use the same number: if the SSR page is exactly full but
// the client compares against a different constant, the load-more sentinel
// is disabled and older/unread conversations stay hidden until a hard
// refresh (see inbox-workspace.cursor.test.ts).
//
// History: 250 → 60 (Speed Insights FCP/LCP regression when list rows
// hydrated up to 50 messages each) → 200 (BORD-521 capped list hydration to
// 1 preview message per row, making a deeper first page cheap again; 200
// covers a production operator's realistic unread backlog without paging) →
// 60 (BORD-995: the SSR conversation page is ~1 KB/row serialized, so 200 rows
// ≈ 217 KB of RSC payload parsed + hydrated before first paint. RUM showed
// /inbox FCP p75 ≈ 4 s even after the template-components payload was cut, so
// we shrink the conversation page back to 60 — still a full first viewport of
// threads — and let the keyset load-more sentinel + the Dexie warm cache
// (BORD-812) page the rest. ~157 KB less payload per load. The constant is
// shared with the client's exactly-full-page load-more comparison, so the
// sentinel re-arms correctly at the smaller size with no further change.)
export const INITIAL_INBOX_PAGE_SIZE = 60;
