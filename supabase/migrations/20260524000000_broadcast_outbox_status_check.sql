-- BORD-717: constrain broadcast_outbox.status to the finite lifecycle values
-- currently written by the broadcast engine.

ALTER TABLE public.broadcast_outbox
  ADD CONSTRAINT broadcast_outbox_status_check
  CHECK (status IN ('pending', 'sent', 'failed')) NOT VALID;

ALTER TABLE public.broadcast_outbox
  VALIDATE CONSTRAINT broadcast_outbox_status_check;
