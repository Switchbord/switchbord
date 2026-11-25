-- TEST ONLY (BORD-1107, run by test/run.sh): a stand-in for the 16 objects of RT's change-capture migration
-- (BORD-1102, supabase/migrations/20261118200500_realtime_change_capture.sql) with stub bodies, so verify.sql's
-- all-or-nothing check 188 can be tamper-tested against a full object set before that migration is on main.
-- Signatures, SECURITY settings and every REVOKE/GRANT line are RT's (migration lines 175-190, 423-427, 799-813);
-- the columns are a minimal subset. run.sh applies it as the master `postgres` only when
-- public.realtime_changes does not exist, and removes it again with `-v rt_standin_drop=1`.
\set ON_ERROR_STOP 1
\if :{?rt_standin_drop}
DO $drop$
DECLARE
  marker constant text := 'sb12 verify stand-in (test/rt-standin.sql)';
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
        (obj_description(to_regclass('public.realtime_capture_settings'), 'pg_class')),
        (obj_description(to_regclass('public.realtime_workspace_state'), 'pg_class')),
        (obj_description(to_regclass('public.realtime_changes'), 'pg_class')),
        (obj_description(to_regclass('public.realtime_publish_cursors'), 'pg_class')),
        (obj_description(to_regprocedure('public.realtime_claim_publish_batch(uuid, text, integer, integer)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_complete_publish(uuid, text, bigint)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_release_publish(uuid, text)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_pending_workspaces(integer, integer)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_changes_since(uuid, bigint, integer)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_ensure_workspace_state(uuid)'), 'pg_proc')),
        (obj_description(to_regprocedure('public.realtime_prune_changes(interval, integer)'), 'pg_proc')),
        (obj_description(to_regprocedure('app.realtime_record_change(uuid, text, uuid, uuid, jsonb)'), 'pg_proc')),
        (obj_description(to_regprocedure('app.realtime_capture_message()'), 'pg_proc')),
        (obj_description(to_regprocedure('app.realtime_capture_conversation()'), 'pg_proc')),
        (obj_description(to_regprocedure('app.realtime_capture_draft()'), 'pg_proc')),
        (obj_description(to_regprocedure('app.realtime_rotate_channel_key()'), 'pg_proc'))
      ) v(d)
     WHERE d IS DISTINCT FROM marker) THEN
    RAISE EXCEPTION 'rt-standin.sql: refusing to drop: not every RT object is the stand-in (RT''s migration applied, or one is missing)';
  END IF;
  DROP TABLE public.realtime_capture_settings, public.realtime_workspace_state, public.realtime_changes,
             public.realtime_publish_cursors;
  DROP FUNCTION public.realtime_claim_publish_batch(uuid, text, integer, integer),
                public.realtime_complete_publish(uuid, text, bigint), public.realtime_release_publish(uuid, text),
                public.realtime_pending_workspaces(integer, integer), public.realtime_changes_since(uuid, bigint, integer),
                public.realtime_ensure_workspace_state(uuid), public.realtime_prune_changes(interval, integer),
                app.realtime_record_change(uuid, text, uuid, uuid, jsonb), app.realtime_capture_message(),
                app.realtime_capture_conversation(), app.realtime_capture_draft(), app.realtime_rotate_channel_key();
END
$drop$;
\else
BEGIN;
CREATE TABLE public.realtime_capture_settings (id boolean PRIMARY KEY DEFAULT true CHECK (id), enabled boolean NOT NULL DEFAULT false);
CREATE TABLE public.realtime_workspace_state (workspace_id uuid PRIMARY KEY, last_seq bigint NOT NULL DEFAULT 0);
CREATE TABLE public.realtime_changes (workspace_id uuid NOT NULL, seq bigint NOT NULL, PRIMARY KEY (workspace_id, seq));
CREATE TABLE public.realtime_publish_cursors (workspace_id uuid PRIMARY KEY, published_seq bigint NOT NULL DEFAULT 0);
ALTER TABLE public.realtime_capture_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realtime_workspace_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realtime_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realtime_publish_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.realtime_capture_settings, public.realtime_workspace_state, public.realtime_changes,
                    public.realtime_publish_cursors
  FROM public, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.realtime_capture_settings TO service_role;
GRANT SELECT, INSERT ON TABLE public.realtime_workspace_state TO service_role;
GRANT SELECT, DELETE ON TABLE public.realtime_changes TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.realtime_publish_cursors TO service_role;

CREATE FUNCTION app.realtime_record_change(uuid, text, uuid, uuid, jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN END $$;
CREATE FUNCTION app.realtime_capture_message() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION app.realtime_capture_conversation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION app.realtime_capture_draft() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION app.realtime_rotate_channel_key() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
REVOKE ALL ON FUNCTION app.realtime_record_change(uuid, text, uuid, uuid, jsonb) FROM public, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.realtime_capture_message() FROM public, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.realtime_capture_conversation() FROM public, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.realtime_capture_draft() FROM public, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.realtime_rotate_channel_key() FROM public, anon, authenticated, service_role;

CREATE FUNCTION public.realtime_claim_publish_batch(p_workspace_id uuid, p_owner text, p_lease_seconds integer DEFAULT 15,
                                                    p_limit integer DEFAULT 500) RETURNS jsonb
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION public.realtime_complete_publish(p_workspace_id uuid, p_owner text, p_published_seq bigint) RETURNS bigint
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN -1; END $$;
CREATE FUNCTION public.realtime_release_publish(p_workspace_id uuid, p_owner text) RETURNS boolean
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN false; END $$;
CREATE FUNCTION public.realtime_pending_workspaces(p_min_age_seconds integer DEFAULT 2, p_limit integer DEFAULT 100)
  RETURNS TABLE (workspace_id uuid, published_seq bigint, last_seq bigint)
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN; END $$;
CREATE FUNCTION public.realtime_changes_since(p_workspace_id uuid, p_after bigint, p_limit integer DEFAULT 200) RETURNS jsonb
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION public.realtime_ensure_workspace_state(p_workspace_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN NULL; END $$;
CREATE FUNCTION public.realtime_prune_changes(p_older_than interval DEFAULT '7 days', p_limit integer DEFAULT 10000) RETURNS integer
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$ BEGIN RETURN 0; END $$;
REVOKE ALL ON FUNCTION public.realtime_claim_publish_batch(uuid, text, integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_complete_publish(uuid, text, bigint) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_release_publish(uuid, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_pending_workspaces(integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_changes_since(uuid, bigint, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_ensure_workspace_state(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.realtime_prune_changes(interval, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.realtime_claim_publish_batch(uuid, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_complete_publish(uuid, text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_release_publish(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_pending_workspaces(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_changes_since(uuid, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_ensure_workspace_state(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.realtime_prune_changes(interval, integer) TO service_role;

DO $mark$
DECLARE
  o text;
BEGIN
  FOREACH o IN ARRAY ARRAY['public.realtime_capture_settings', 'public.realtime_workspace_state', 'public.realtime_changes',
                           'public.realtime_publish_cursors'] LOOP
    EXECUTE format('COMMENT ON TABLE %s IS %L', o, 'sb12 verify stand-in (test/rt-standin.sql)');
  END LOOP;
  FOREACH o IN ARRAY ARRAY['public.realtime_claim_publish_batch(uuid, text, integer, integer)',
                           'public.realtime_complete_publish(uuid, text, bigint)', 'public.realtime_release_publish(uuid, text)',
                           'public.realtime_pending_workspaces(integer, integer)', 'public.realtime_changes_since(uuid, bigint, integer)',
                           'public.realtime_ensure_workspace_state(uuid)', 'public.realtime_prune_changes(interval, integer)',
                           'app.realtime_record_change(uuid, text, uuid, uuid, jsonb)', 'app.realtime_capture_message()',
                           'app.realtime_capture_conversation()', 'app.realtime_capture_draft()', 'app.realtime_rotate_channel_key()'] LOOP
    EXECUTE format('COMMENT ON FUNCTION %s IS %L', o, 'sb12 verify stand-in (test/rt-standin.sql)');
  END LOOP;
END
$mark$;
COMMIT;
\endif
