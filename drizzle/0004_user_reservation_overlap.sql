-- Hand-written migration: Drizzle's schema DSL cannot express EXCLUDE
-- constraints.
--
-- A user may not hold two active reservations whose times overlap, even in
-- different rooms. Like reservations_no_overlap, the range is half-open, so a
-- booking ending at 11:00 does not conflict with one starting at 11:00, and
-- cancelled and completed reservations are ignored.
--
-- This fails if the database already contains overlapping active
-- reservations for one user. Cancel those before applying it.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_user_no_overlap" EXCLUDE USING gist (
  "user_id" WITH =,
  tstzrange("start_time", "end_time", '[)') WITH &&
) WHERE ("status" = 'active');
