begin;

-- Slice 4: GB-Agent outcome telemetry.
-- Extend the responder_runs.review_outcome CHECK to recognise the new terminal
-- outcomes produced by the operator review surface:
--   dismissed  -- operator dismissed/closed the draft surface without acting
--   timeout    -- the review window elapsed without an operator decision (sweeper)
--   failed     -- the send/finalize path failed
-- This migration is intentionally isolated: it touches ONLY the constraint so it
-- can be reasoned about and rolled back independently of the RPC changes.

alter table public.responder_runs
  drop constraint if exists responder_runs_review_outcome_check;

alter table public.responder_runs
  add constraint responder_runs_review_outcome_check
  check (review_outcome in (
    'not_reviewable',
    'pending',
    'accepted',
    'accepted_edited',
    'rejected',
    'expired',
    'blocked',
    'handoff',
    'dismissed',
    'timeout',
    'failed'
  ));

commit;
