import { Button } from "./button";
import type { WhatsAppConversation } from "./whatsapp-types";

interface ContactDrawerProps {
  readonly conversation: WhatsAppConversation | null;
}

export const ContactDrawer = ({ conversation }: ContactDrawerProps) => {
  if (!conversation) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-400">
        <p className="text-sm">No contact selected</p>
        <p className="text-xs uppercase tracking-[0.4em]">Live once ready</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-5 text-sm">
      <div className="space-y-1">
        <p className="text-xs uppercase tracking-[0.4em] text-slate-400">
          Contact
        </p>
        <h3 className="text-xl font-semibold">{conversation.contactName}</h3>
        <p className="text-slate-300">{conversation.phone}</p>
      </div>
      <div className="space-y-2 rounded-2xl border border-white/5 bg-white/5 p-4 text-xs uppercase tracking-[0.4em] text-slate-400">
        <p>
          Status: <span className="text-slate-100">{conversation.status}</span>
        </p>
        <p>
          Last seen: <span className="text-slate-100">{conversation.lastActivity}</span>
        </p>
        <p>
          Unread: <span className="text-slate-100">{conversation.unread}</span>
        </p>
      </div>
      <Button className="w-full" variant="secondary">
        Add internal note
      </Button>
      <Button className="w-full" variant="outline">
        Export conversation
      </Button>
      <div className="mt-auto space-y-2 rounded-2xl border border-white/5 bg-slate-900/50 p-4 text-xs text-slate-300">
        <p className="text-slate-400">Conversation Tags</p>
        <div className="flex flex-wrap gap-2">
          {conversation.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-white/10 px-3 py-1 uppercase tracking-[0.4em]"
            >
              {tag}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};
