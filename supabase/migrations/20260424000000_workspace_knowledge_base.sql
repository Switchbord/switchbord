-- BORD-321: Knowledge base + contact notes tables for AI assistant CRM tools.

-- -------------------------------------------------------------------------
-- workspace_knowledge_entries — FAQ / docs / policies searchable by the
-- assistant's knowledgeBaseSearch tool.
-- -------------------------------------------------------------------------

create table public.workspace_knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null,
  body text not null,
  tags text[] default array[]::text[],
  source_url text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_knowledge_entries_workspace
  on public.workspace_knowledge_entries(workspace_id);

create index idx_knowledge_entries_search
  on public.workspace_knowledge_entries
  using gin (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, '')));

alter table public.workspace_knowledge_entries enable row level security;

-- Workspace members can read KB entries for their workspace.
create policy "workspace_knowledge_entries_select"
  on public.workspace_knowledge_entries
  for select
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = workspace_knowledge_entries.workspace_id
        and wm.user_id = auth.uid()
    )
  );

-- Admins/owners can insert/update/delete.
create policy "workspace_knowledge_entries_write"
  on public.workspace_knowledge_entries
  for all
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = workspace_knowledge_entries.workspace_id
        and wm.user_id = auth.uid()
        and wm.role in ('owner', 'admin')
    )
  )
  with check (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = workspace_knowledge_entries.workspace_id
        and wm.user_id = auth.uid()
        and wm.role in ('owner', 'admin')
    )
  );

-- -------------------------------------------------------------------------
-- contact_notes — internal notes attached to contacts, not visible in the
-- conversation thread. Used by recordContactNote assistant tool.
-- -------------------------------------------------------------------------

create table if not exists public.contact_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  author_user_id uuid references auth.users(id),
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_contact_notes_contact
  on public.contact_notes(contact_id);

create index if not exists idx_contact_notes_workspace
  on public.contact_notes(workspace_id);

alter table public.contact_notes enable row level security;

create policy "contact_notes_select"
  on public.contact_notes
  for select
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = contact_notes.workspace_id
        and wm.user_id = auth.uid()
    )
  );

create policy "contact_notes_insert"
  on public.contact_notes
  for insert
  with check (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = contact_notes.workspace_id
        and wm.user_id = auth.uid()
    )
  );

-- -------------------------------------------------------------------------
-- Seed: GB Viaggi (workspace bd30c663-ab2a-4d2c-962e-8ee59d79f427) FAQs.
-- Italian content — travel agency.
-- -------------------------------------------------------------------------

insert into public.workspace_knowledge_entries (workspace_id, title, body, tags)
values
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Orari di apertura',
    'Siamo aperti dal lunedì al venerdì dalle 9:00 alle 18:00, e il sabato dalle 9:00 alle 13:00. La domenica siamo chiusi. Per urgenze fuori orario potete scriverci su WhatsApp e vi risponderemo il prossimo giorno lavorativo.',
    array['orari', 'apertura', 'contatti']
  ),
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Come pagare',
    'Accettiamo diversi metodi di pagamento: bonifico bancario, carta di credito (Visa, Mastercard, American Express), PayPal e Satispay. Per prenotazioni superiori a 3.000 euro è richiesto un acconto del 30% al momento della conferma e il saldo entro 30 giorni dalla partenza. Per importi inferiori il pagamento è completo alla conferma.',
    array['pagamenti', 'bonifico', 'carta', 'paypal']
  ),
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Politica di cancellazione',
    'Cancellazione gratuita fino a 30 giorni prima della partenza. Tra 29 e 15 giorni prima: penale del 25% dell''importo totale. Tra 14 e 7 giorni prima: penale del 50%. Meno di 7 giorni prima della partenza o no-show: penale del 100%. Consigliamo sempre di sottoscrivere un''assicurazione annullamento al momento della prenotazione.',
    array['cancellazione', 'rimborso', 'penali']
  ),
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Come ricevere una fattura',
    'Per ricevere la fattura elettronica dovete comunicarci al momento della prenotazione: ragione sociale, partita IVA o codice fiscale, codice destinatario SDI (o indirizzo PEC), e indirizzo di fatturazione. La fattura viene emessa entro 12 giorni dal pagamento e inviata tramite il Sistema di Interscambio. Per privati emettiamo ricevuta fiscale su richiesta.',
    array['fattura', 'fatturazione', 'iva', 'sdi']
  ),
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Documenti di viaggio',
    'Per viaggi in Unione Europea è sufficiente la carta d''identità valida per l''espatrio. Per destinazioni extra-UE è necessario il passaporto con validità residua di almeno 6 mesi dalla data di rientro. Per alcuni Paesi (USA, Canada, Australia, UK) è richiesto anche un visto o autorizzazione elettronica (ESTA, eTA, ETA, ETIAS). Verificate sempre i requisiti sul sito Viaggiare Sicuri della Farnesina prima della partenza.',
    array['documenti', 'passaporto', 'visto', 'carta-identita']
  ),
  (
    'bd30c663-ab2a-4d2c-962e-8ee59d79f427',
    'Assicurazione viaggio',
    'Offriamo polizze assicurative complete che coprono annullamento, assistenza medica, bagaglio, e interruzione del viaggio. Il costo varia in base alla destinazione e alla durata (tipicamente tra 3% e 7% del costo del viaggio). Per destinazioni extra-UE l''assicurazione medica è fortemente consigliata. La polizza va sottoscritta entro 48 ore dalla conferma della prenotazione.',
    array['assicurazione', 'polizza', 'annullamento', 'medica']
  );
