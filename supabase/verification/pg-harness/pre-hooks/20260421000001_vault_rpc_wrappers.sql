-- BORD-1087 / BORD-1086 (DB-09 drift): production has the two app_private secret functions, but no
-- migration creates them, and 20260421000001_vault_rpc_wrappers.sql wraps them. Replay needs a
-- stand-in before that migration. Reuses the BORD-1085 stand-in (SECURITY DEFINER, no pinned
-- search_path, like production before BORD-1085). Harness container only.
create schema if not exists app_private;
\ir ../../bord1085_local_harness/prod_only_functions.sql
