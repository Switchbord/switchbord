-- Template Builder: add parameter_format to templates (BCP: BORD-template-builder).
-- Distinguishes Meta's positional ({{1}}, {{2}}) vs named ({{variable_name}})
-- parameter conventions per https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates
alter table public.templates
  add column if not exists parameter_format text
    check (parameter_format in ('POSITIONAL','NAMED'));
