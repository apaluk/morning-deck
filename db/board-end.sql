-- The end of the views. db-init runs this file last: after db/board.sql and the views of each integration
-- (integrations/<name>/view.sql). Every statement is idempotent.

-- board_errors: the errors of the last sync of all integrations (columns panel, source, message, generated_at), and
-- board_updates: the time of the last sync of each integration (columns panel, generated_at). panel is the name of the
-- integration (the `name` of integrations/<name>/card.mjs). Each integration has a view board_errors_<name> and a view
-- board_updates_<name>; these two views are the union of them. An integration that is not there has no rows.
DO $$
DECLARE errors text; updates text;
BEGIN
  SELECT string_agg(format('SELECT panel::text, source::text, message::text, generated_at FROM %I', viewname), ' UNION ALL ' ORDER BY viewname)
    INTO errors FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'board\_errors\_%';
  SELECT string_agg(format('SELECT panel::text, generated_at FROM %I', viewname), ' UNION ALL ' ORDER BY viewname)
    INTO updates FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'board\_updates\_%';
  EXECUTE 'CREATE VIEW board_errors AS ' || COALESCE(errors,
    'SELECT NULL::text AS panel, NULL::text AS source, NULL::text AS message, NULL::timestamptz AS generated_at WHERE false');
  EXECUTE 'CREATE VIEW board_updates AS ' || COALESCE(updates, 'SELECT NULL::text AS panel, NULL::timestamptz AS generated_at WHERE false');
END
$$;

-- The board reads only the board_* views.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM board_ro;
GRANT CONNECT ON DATABASE morning_deck TO board_ro;
GRANT USAGE ON SCHEMA public TO board_ro;
DO $$
DECLARE v text;
BEGIN
  FOR v IN SELECT viewname FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'board\_%' LOOP
    EXECUTE format('GRANT SELECT ON %I TO board_ro', v);
  END LOOP;
END
$$;
