import { Button } from "./button";
import { Badge } from "./badge";
import type { WhatsAppConversation } from "./whatsapp-types";

interface ConversationDetailProps {
  readonly conversation: WhatsAppConversation | null;
  readonly onOpenContact: () => void;
  readonly onSendTemplate: () => void;
}

export const ConversationDetail = ({
  conversation,
  onOpenContact,
  onSendTemplate,
}: ConversationDetailProps) => {
  if (!conversation) {
    return (
      <div className="flex h-64 items-center justify-center rounded-2xl border border-dashed border-white/30">
        <p className="text-sm text-slate-400">
          Select a conversation to view details.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.3em] text-slate-400">
            {conversation.phone}
          </p>
          <h2 className="text-2xl font-semibold">{conversation.contactName}</h2>
        </div>
        <Button variant="ghost" onClick={onOpenContact}>
          View contact
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {conversation.tags.map((tag) => (
          <Badge key={tag} variant="outline">
            {tag}
          </Badge>
        ))}
        <Badge>{conversation.status}</Badge>
      </div>
      <div className="flex-1 space-y-3 overflow-auto rounded-2xl border border-white/5 p-4 bg-slate-950/70">
        {conversation.messages.map((message) => (
          <div
            key={message.id}
            className={`rounded-2xl border px-4 py-3 ${
              message.direction === "outbound"
                ? "border-emerald-500/60 bg-emerald-500/10 self-end text-right"
                : "border-white/10 bg-white/5 text-left"
            }`}
          >
            <p className="text-sm text-slate-100">{message.body}</p>
            <div className="mt-2 flex items-center justify-between text-[0.65rem] uppercase tracking-[0.4em] text-slate-400">
              <span>{message.timestamp}</span>
              <span>{message.status}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3">
        <Button variant="secondary" onClick={onSendTemplate}>
          Send template
        </Button>
        <p className="text-xs text-slate-400">
          Last update {conversation.lastActivity}
        </p>
      </div>
    </div>
  );
};
