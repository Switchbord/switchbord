import { Input } from "./input";
import { useDeferredValue, useEffectEvent } from "react";
import type { WhatsAppConversation } from "./whatsapp-types";

interface ConversationListProps {
  readonly conversations: ReadonlyArray<WhatsAppConversation>;
  readonly selectedId: string | null;
  readonly onSelect: (conversationId: string) => void;
  readonly onSearch: (value: string) => void;
  readonly searchValue: string;
}

const metaFor = (conversation: WhatsAppConversation) =>
  `${conversation.status} · ${conversation.unread} unread`;

export const ConversationList = ({
  conversations,
  selectedId,
  onSelect,
  onSearch,
  searchValue,
}: ConversationListProps) => {
  const deferredSearch = useDeferredValue(searchValue);
  const filtered = conversations.filter((conversation) =>
    conversation.contactName
      .toLowerCase()
      .includes(deferredSearch.toLowerCase())
  );

  const handleSelect = useEffectEvent((conversationId: string) => {
    onSelect(conversationId);
  });

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="space-y-1">
        <p className="text-xs uppercase tracking-[0.3em] text-slate-400">Inbox</p>
        <Input
          value={searchValue}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Search conversations"
        />
      </div>
      <div className="flex flex-1 flex-col gap-2 overflow-auto pr-1">
        {filtered.map((conversation) => (
          <button
            key={conversation.id}
            type="button"
            onClick={() => handleSelect(conversation.id)}
            className={`relative flex w-full flex-col gap-1 rounded-2xl border px-4 py-3 text-start transition ${
              conversation.id === selectedId
                ? "border-emerald-400 bg-emerald-500/10 shadow-[0_0_30px_rgba(16,185,129,0.15)]"
                : "border-white/5 bg-white/5 hover:border-white/40"
            }`}
          >
            <div className="flex items-center justify-between text-sm font-semibold">
              <span>{conversation.contactName}</span>
              <span className="text-xs text-slate-400">
                {conversation.lastActivity}
              </span>
            </div>
            <p className="text-xs text-slate-300">{conversation.lastMessage}</p>
            <div className="flex items-center justify-between text-[0.65rem] uppercase tracking-[0.4em] text-slate-400">
              <span>{conversation.status}</span>
              <span>{conversation.unread} new</span>
            </div>
          </button>
        ))}
        {filtered.length === 0 && (
          <p className="mt-4 text-sm text-slate-400">
            No conversations match "{deferredSearch}".
          </p>
        )}
      </div>
    </div>
  );
};
