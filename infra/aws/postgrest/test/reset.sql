-- Reset the mutable bridge parity fixtures to a known state (BORD-1108). LOCAL HARNESS ONLY.
-- Runs before every write case, once per target, so both targets start from the same rows.
begin;
truncate public.bridge_parity_people, public.bridge_parity_teams, public.bridge_parity_items,
    public.bridge_parity_notes;
insert into public.bridge_parity_teams (id, name) values (1, 'alpha'), (2, 'beta'), (3, 'gamma');
insert into public.bridge_parity_people (id, name, team_id, mentor_team_id, note) values
    (1, 'person-1', 1, 2, 'note-1'),
    (2, 'person-2', 1, null, null),
    (3, 'person-3', 2, 1, 'note-3'),
    (4, 'person-4', 3, null, null),
    (5, 'person-5', 2, 3, 'note-5'),
    (6, 'person-6', 1, 1, null);
insert into public.bridge_parity_items (id, sku, qty, tag) values
    (1, 'sku-1', 10, 'a'), (2, 'sku-2', 20, 'a'), (3, 'sku-3', 30, 'b'),
    (4, 'sku-4', 40, 'b'), (5, 'sku-5', 50, 'a'), (6, 'sku-6', 60, null);
insert into public.bridge_parity_notes (id, owner, body) values
    (1, '00000000-0000-4000-8000-00000000000a', 'note-a-1'),
    (2, '00000000-0000-4000-8000-00000000000b', 'note-b-1'),
    (3, '00000000-0000-4000-8000-00000000000a', 'note-a-2');
commit;
