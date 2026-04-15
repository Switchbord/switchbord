-- Add verbose validation details to workspace_secret_bindings
-- so users can see what went wrong without checking logs.

alter table app_private.workspace_secret_bindings
  add column if not exists last_error_message text,
  add column if not exists last_validated_details jsonb;

comment on column app_private.workspace_secret_bindings.last_error_message is
  'Human-readable error from the last validation attempt (e.g. Meta Graph API error message).';
comment on column app_private.workspace_secret_bindings.last_validated_details is
  'Structured details from the last validation: API response, checked endpoint, phone_number_id used, etc.';
