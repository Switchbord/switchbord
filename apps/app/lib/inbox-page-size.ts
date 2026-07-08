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
// covers a production operator's realistic unread backlog without paging).
export const INITIAL_INBOX_PAGE_SIZE = 200;
