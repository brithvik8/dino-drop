-- Migration 002: Allow NULL expires_at on public.shared_files for files that never expire.
-- Safe rollout: preserves all existing rows and timestamps, drops NOT NULL without locking/rewriting table,
-- and remains backwards-compatible with the prior backend until the new backend is deployed.

ALTER TABLE public.shared_files
  ALTER COLUMN expires_at DROP DEFAULT,
  ALTER COLUMN expires_at DROP NOT NULL;

CREATE INDEX IF NOT EXISTS shared_files_expires_at_not_null_idx
  ON public.shared_files (expires_at)
  WHERE expires_at IS NOT NULL;
