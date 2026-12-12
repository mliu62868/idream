-- Proactive companion messages: opt-in, bounded cadence, and durable provenance.
-- SUPERSEDED: Prisma owns this DDL. Migration 20260912080000_proactive_messages
-- created snake_case columns and 20260912210000_proactive_columns_camel_case
-- renamed them to the table's camelCase convention ("proactiveEnabled",
-- "proactiveIntervalHours", "proactiveNextAt"). The original copy of the first
-- migration kept here re-added the obsolete snake_case columns, constraint and
-- index on replay. Apply schema changes with `prisma migrate deploy`; this file
-- is now a no-op on a migrated database and refuses on any other.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'recent_chats' AND column_name = 'proactiveEnabled'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'chat_turns' AND column_name = 'origin'
  ) THEN
    RAISE EXCEPTION 'Proactive message columns are missing; run prisma migrate deploy instead of this file';
  END IF;
END $$;
