-- BORD-1085 local harness: which heavyweight locks does each statement type in the
-- migration take? Runs inside a transaction that is rolled back. LOCAL ONLY.
begin;
set local lock_timeout = '2s';

create temp table lock_report (stmt text, locktype text, object text, mode text);

revoke insert on table public.outbox_jobs from authenticated;
insert into lock_report
select 'REVOKE ON TABLE', l.locktype, coalesce(l.relation::regclass::text, l.classid::regclass::text || ':' || l.objid), l.mode
  from pg_locks l
 where l.pid = pg_backend_pid() and l.locktype in ('relation', 'object')
   and coalesce(l.relation::regclass::text, '') not in ('lock_report', 'pg_locks')
   and coalesce(l.relation::regclass::text, '') not like 'pg\_%';
select * from lock_report order by 1, 3;
rollback;

begin;
create temp table lock_report2 (stmt text, locktype text, object text, mode text);
revoke execute on function public.sb_read_workspace_secret(uuid, text) from authenticated;
alter function public.sb_read_workspace_secret(uuid, text) set search_path = app_private, vault, public, pg_temp;
insert into lock_report2
select 'REVOKE/ALTER FUNCTION', l.locktype, coalesce(l.relation::regclass::text, l.classid::regclass::text || ':' || l.objid), l.mode
  from pg_locks l
 where l.pid = pg_backend_pid() and l.locktype in ('relation', 'object')
   and coalesce(l.relation::regclass::text, '') not in ('lock_report2', 'pg_locks')
   and coalesce(l.relation::regclass::text, '') not like 'pg\_%';
select * from lock_report2 order by 1, 3;
rollback;

begin;
create temp table lock_report3 (stmt text, locktype text, object text, mode text);
alter policy "Service role can manage usage stats" on public.usage_stats to public;
insert into lock_report3
select 'ALTER POLICY', l.locktype, coalesce(l.relation::regclass::text, l.classid::regclass::text || ':' || l.objid), l.mode
  from pg_locks l
 where l.pid = pg_backend_pid() and l.locktype in ('relation', 'object')
   and coalesce(l.relation::regclass::text, '') not in ('lock_report3', 'pg_locks')
   and coalesce(l.relation::regclass::text, '') not like 'pg\_%';
select * from lock_report3 order by 1, 3;
rollback;
