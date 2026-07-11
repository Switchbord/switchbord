begin;

-- Fix responder_text_edit_distance: catastrophic O(n*m) cost on the common
-- case where the two inputs are IDENTICAL (discovered during a BORD-944-OPS
-- backlog sweep, 2026-07-11).
--
-- Measured live: a single call with two identical 1866-char strings took
-- 82.87 seconds of pure Postgres execution time (EXPLAIN ANALYZE), because
-- the function runs the full Levenshtein dynamic-programming loop
-- unconditionally, even when the strings are byte-for-byte equal (the
-- correct answer, 0, is knowable in O(1)). accept_message_draft_for_dispatch
-- calls this function unconditionally on EVERY accept as part of its
-- Slice 4 telemetry -- and 100% of the last 24h's accepted drafts had
-- edited=false (draft content unchanged by the operator), meaning EVERY
-- accept of a long draft pays this unnecessary O(n^2) cost. This is a severe,
-- real contributor to accept-time timeouts and stuck-pending drafts: an
-- operator clicking Accept on a long, unedited draft can have that request
-- hang for 80+ seconds purely on this telemetry side-calculation, well past
-- most client/proxy timeouts, with no operator-visible indication of why.
--
-- Fix: add an O(1) early return when the two (already-truncated) inputs are
-- identical, before entering the O(n*m) loop. This changes NOTHING about the
-- computed value for non-identical inputs, and is exactly correct for
-- identical inputs (edit distance of a string to itself is always 0).
--
-- Same signature (text, text) -> integer, so CREATE OR REPLACE is safe.

create or replace function public.responder_text_edit_distance(
  a text,
  b text
)
returns integer
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  s text := left(coalesce(a, ''), 2000);
  t text := left(coalesce(b, ''), 2000);
  m integer := length(s);
  n integer := length(t);
  i integer;
  j integer;
  prev integer[];
  curr integer[];
  cost integer;
begin
  if m = 0 then
    return n;
  end if;
  if n = 0 then
    return m;
  end if;

  -- BORD-944-OPS: O(1) fast path for the overwhelmingly common case (100% of
  -- accepts in the last 24h had edited=false, i.e. identical content). Skips
  -- the O(n*m) DP loop entirely -- a truncated-length-2000 comparison is
  -- itself O(n) worst case, negligible next to the loop it replaces.
  if s = t then
    return 0;
  end if;

  prev := array(select g from generate_series(0, n) as g);
  curr := array_fill(0, array[n + 1]);

  for i in 1..m loop
    curr[1] := i;
    for j in 1..n loop
      if substr(s, i, 1) = substr(t, j, 1) then
        cost := 0;
      else
        cost := 1;
      end if;
      curr[j + 1] := least(
        curr[j] + 1,        -- insertion
        prev[j + 1] + 1,    -- deletion
        prev[j] + cost      -- substitution
      );
    end loop;
    prev := curr;
  end loop;

  return prev[n + 1];
end;
$$;

comment on function public.responder_text_edit_distance(text, text) is
  'N3 + BORD-944-OPS: bounded Levenshtein-style edit distance (both inputs capped to 2000 chars). Returns 0 immediately for identical inputs without running the O(n*m) DP loop -- the overwhelmingly common case for unedited accepts (100% of last-24h accepts as of 2026-07-11), and the case that previously took 80+ seconds on long drafts and drove accept-time timeouts.';

revoke all on function public.responder_text_edit_distance(text, text) from public;
revoke all on function public.responder_text_edit_distance(text, text) from anon;
revoke all on function public.responder_text_edit_distance(text, text) from authenticated;
grant execute on function public.responder_text_edit_distance(text, text) to service_role;

commit;
