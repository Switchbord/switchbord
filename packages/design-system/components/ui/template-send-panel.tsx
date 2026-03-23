import { useDeferredValue } from "react";
import type { WhatsAppTemplate } from "./whatsapp-types";

interface TemplateSendPanelProps {
  readonly templates: readonly WhatsAppTemplate[];
  readonly onSelect: (templateId: string) => void;
  readonly selectedId: string | null;
}

export const TemplateSendPanel = ({
  templates,
  onSelect,
  selectedId,
}: TemplateSendPanelProps) => {
  const deferredSelection = useDeferredValue(selectedId);

  return (
    <div className="space-y-3 text-sm text-slate-100">
      <p className="text-xs uppercase tracking-[0.4em] text-slate-400">
        Templates
      </p>
      <div className="flex flex-col gap-3">
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            onClick={() => onSelect(template.id)}
            className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition ${
              deferredSelection === template.id
                ? "border-emerald-400 bg-emerald-500/10"
                : "border-white/5 bg-white/5 hover:border-white/40"
            }`}
          >
            <div>
              <p className="text-sm font-semibold">{template.name}</p>
              <p className="text-xs text-slate-300">{template.preview}</p>
            </div>
            <span className="text-[0.65rem] uppercase tracking-[0.4em] text-slate-400">
              {template.language}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
