import type { ReactNode } from "react";

interface WhatsAppDashboardProps {
  readonly sidebar: ReactNode;
  readonly main: ReactNode;
  readonly contactPanel?: ReactNode;
  readonly header?: ReactNode;
  readonly statusBar?: ReactNode;
}

export const WhatsAppDashboard = ({
  sidebar,
  main,
  contactPanel,
  header,
  statusBar,
}: WhatsAppDashboardProps) => (
  <section className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-900 font-sans text-slate-50">
    <div className="mx-auto flex max-w-[1400px] flex-col gap-1 px-4 pb-8 pt-6 lg:px-6">
      <div className="flex items-center justify-between rounded-3xl border border-white/10 bg-white/5 px-6 py-4 backdrop-blur-md shadow-xl shadow-slate-900/40">
        <div>
          <p className="text-xs uppercase tracking-[0.3em] text-slate-400">
            Charles Replacement
          </p>
          <h1 className="text-2xl font-semibold leading-tight">
            WhatsApp Operations Central
          </h1>
        </div>
        <div className="flex items-center gap-4 text-sm text-slate-300">
          <a
            href="https://help.hello-charles.com"
            target="_blank"
            rel="noreferrer"
            className="rounded-full border border-white/20 px-3 py-1 text-xs uppercase tracking-[0.2em] text-white transition hover:border-white/60"
          >
            Reference
          </a>
          <span>v1.0</span>
        </div>
      </div>
      {header && (
        <div className="rounded-3xl border border-white/10 bg-white/5 px-6 py-4 shadow-inner shadow-slate-950/40">
          {header}
        </div>
      )}
      <div className="flex flex-1 gap-4">
        <aside className="w-full max-w-[320px] rounded-3xl border border-white/5 bg-white/5 p-4 shadow-lg shadow-slate-900/60 backdrop-blur">
          {sidebar}
        </aside>
        <div className="flex flex-1 flex-col gap-4">
          <div className="rounded-3xl border border-white/10 bg-slate-900/60 p-4 shadow-xl shadow-slate-950/60 backdrop-blur">
            {main}
          </div>
          {statusBar && (
            <div className="rounded-3xl border border-white/5 bg-white/5 p-4 text-xs uppercase tracking-[0.3em] text-slate-300">
              {statusBar}
            </div>
          )}
        </div>
        {contactPanel && (
          <aside className="w-[360px] rounded-3xl border border-white/5 bg-white/5 p-4 shadow-lg shadow-slate-900/60 backdrop-blur">
            {contactPanel}
          </aside>
        )}
      </div>
    </div>
  </section>
);
