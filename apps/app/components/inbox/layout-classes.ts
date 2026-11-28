// Layout class contracts for the desktop inbox.
// Kept as plain strings so independent-scroll behavior is easy to unit-test
// and the JSX stays readable.

export const INBOX_VIEWPORT_SHELL_CLASS =
	"flex min-h-0 w-full flex-1 flex-col overflow-hidden";

export const INBOX_WORKSPACE_BODY_CLASS = "flex min-h-0 flex-1 overflow-hidden";

// Zero-visual-width resizer: the button consumes no layout width and simply
// overlays the thread column's existing border line. An absolutely-positioned
// 10px child span (inside the JSX) provides the drag hit area, and a textured
// grip handle floats above the divider.
export const INBOX_PANE_RESIZER_CLASS =
	"group relative hidden w-0 shrink-0 cursor-col-resize items-center justify-center overflow-visible transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:flex";

export const INBOX_THREAD_COLUMN_CLASS =
	"relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-border/70 bg-background shadow-[inset_18px_0_30px_-34px_rgba(15,23,42,0.45),inset_-18px_0_30px_-34px_rgba(15,23,42,0.45)]";

// Top inset shadow only — the old bottom inset shadow painted a dark smudge
// band above the floating composer bubble, so it was removed. The
// `inbox-overlay-scrollbar` utility (styles.css) restyles the native
// scrollbar of the nested Virtuoso scroller into a floating pill.
export const INBOX_MESSAGES_SCROLL_REGION_CLASS =
	"inbox-chat-bg inbox-overlay-scrollbar relative min-h-0 flex-1 overflow-hidden shadow-[inset_0_18px_30px_-32px_rgba(15,23,42,0.36)]";

const DATE_SEPARATOR_PILL_CLASS =
	"mx-auto my-3 flex w-fit justify-center rounded-full border border-border/70 bg-background/90 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-sm backdrop-blur supports-[backdrop-filter]:bg-background/75";

export const INBOX_MESSAGE_DATE_SEPARATOR_CLASS = `sticky top-3 z-20 ${DATE_SEPARATOR_PILL_CLASS}`;

// Inside a virtualized row `sticky` has nothing to stick to (each row is its
// own box), so rows rendered by InboxThreadMessageList on mobile use the plain
// pill.
export const INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS = DATE_SEPARATOR_PILL_CLASS;

// Minimal layout class for the desktop chat composer. The visual bubble
// (rounded, border, background, padding, shadow) lives INSIDE the composer
// JSX — the layout class only owns the 16px gutters and the sticky
// anchoring so the test contract stays small.
export const INBOX_COMPOSER_CLASS =
	"inbox-chat-bg sticky bottom-0 z-10 flex-none px-4 pb-4";

export const INBOX_CONTACT_PANE_CLASS =
	"flex min-h-0 w-[320px] flex-col overflow-hidden bg-background";

export const INBOX_CONTACT_SCROLL_REGION_CLASS =
	"min-h-0 flex-1 overflow-hidden";

// Like the desktop region, the mobile thread is a virtualized list: its
// Virtuoso scroller owns scrolling, and the region is the `relative`
// positioning box for the floating scroll-to-bottom button.
// Mobile placement of the floating scroll-to-bottom button (merged over its
// desktop `right-5 bottom-4`). The message region ends above the composer and
// the fixed tab bar, so `bottom-3` keeps it clear of both and of the bottom
// safe area they sit over; the right offset never goes under a landscape notch.
export const INBOX_MOBILE_SCROLL_TO_BOTTOM_BUTTON_CLASS =
	"right-[max(0.75rem,env(safe-area-inset-right))] bottom-3";

export const INBOX_MOBILE_MESSAGE_SCROLL_CLASS =
	"inbox-chat-bg inbox-overlay-scrollbar relative min-h-0 flex-1 overflow-hidden shadow-[inset_0_16px_28px_-30px_rgba(15,23,42,0.36)]";

export const INBOX_MOBILE_COMPOSER_CLASS =
	"sticky bottom-0 z-10 flex-none border-t border-border/70 bg-card/95 p-3 shadow-[0_-18px_36px_-28px_rgba(15,23,42,0.45),0_-4px_14px_-12px_rgba(15,23,42,0.28)] backdrop-blur supports-[backdrop-filter]:bg-card/85";
