-- TEST ONLY (BORD-1107): synthetic fixtures for the parity harness, loaded as `postgres` into BOTH
-- throwaway databases. Fixed ids, fictional names, reserved fictional numbers (+1 555 01xx) only.
-- Idempotent: removes its own rows first.

DELETE FROM public.contacts WHERE workspace_id IN ('0b5e1107-0000-4000-8000-00000000000a', '0b5e1107-0000-4000-8000-00000000000b');
DELETE FROM public.workspace_members WHERE workspace_id IN ('0b5e1107-0000-4000-8000-00000000000a', '0b5e1107-0000-4000-8000-00000000000b');
DELETE FROM public.workspaces WHERE id IN ('0b5e1107-0000-4000-8000-00000000000a', '0b5e1107-0000-4000-8000-00000000000b');
DELETE FROM auth.users WHERE id IN ('0b5e1107-0000-4000-8000-0000000000a1', '0b5e1107-0000-4000-8000-0000000000b1');

INSERT INTO auth.users (id, aud, role, email) VALUES
  ('0b5e1107-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'member@example.invalid'),
  ('0b5e1107-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'outsider@example.invalid');

INSERT INTO public.workspaces (id, slug, name) VALUES
  ('0b5e1107-0000-4000-8000-00000000000a', 'sb12-parity-a', 'Parity Workspace A'),
  ('0b5e1107-0000-4000-8000-00000000000b', 'sb12-parity-b', 'Parity Workspace B');

-- The member belongs to workspace A only; the outsider to nothing.
DELETE FROM public.workspace_members WHERE workspace_id IN ('0b5e1107-0000-4000-8000-00000000000a', '0b5e1107-0000-4000-8000-00000000000b');
INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES
  ('0b5e1107-0000-4000-8000-00000000000a', '0b5e1107-0000-4000-8000-0000000000a1', 'agent');

INSERT INTO public.contacts (id, workspace_id, phone_e164, name) VALUES
  ('0b5e1107-0000-4000-8000-0000000000c1', '0b5e1107-0000-4000-8000-00000000000a', '+15550100', 'Fixture One'),
  ('0b5e1107-0000-4000-8000-0000000000c2', '0b5e1107-0000-4000-8000-00000000000a', '+15550101', 'Fixture Two'),
  ('0b5e1107-0000-4000-8000-0000000000c3', '0b5e1107-0000-4000-8000-00000000000a', '+15550102', 'Fixture Three'),
  ('0b5e1107-0000-4000-8000-0000000000c4', '0b5e1107-0000-4000-8000-00000000000b', '+15550103', 'Fixture Four');
