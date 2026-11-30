-- Pro player headshots (2026-12): a real face for every player, from the best source we may use.
--   photo           what the site and Plaibook show (unchanged meaning: the served URL)
--   photo_provider  the provider's own photo URL as synced (150 px; about one in six is its grey silhouette)
--   photo_source    where `photo` comes from: provider | commons (Wikidata P18, Wikimedia Commons) | club | submitted
--   photo_px        the short side of the stored image (quality)
--   photo_checked_at when the photo job last looked at this player (ordered NULLS FIRST by the job)
--   photo_blocked   a wrong person or a photo we must not show (set by hand); the job then leaves the player alone
ALTER TABLE public.pro_players
  ADD COLUMN IF NOT EXISTS photo_provider text,
  ADD COLUMN IF NOT EXISTS photo_source text,
  ADD COLUMN IF NOT EXISTS photo_px smallint,
  ADD COLUMN IF NOT EXISTS photo_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS photo_blocked boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE public.pro_players ADD CONSTRAINT pro_players_photo_source_chk CHECK (photo_source IS NULL OR photo_source IN ('provider', 'commons', 'club', 'submitted'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- What is there today came from the provider: pro-photos records it in photo_provider as it checks each player (a
-- bulk UPDATE over 670k rows timed out the management API on 2026-11-30, and the job reads `photo` as the provider's
-- when photo_source is null).

-- The provider sync upserts the whole profile row (photo included) every time it reads a player. A photo we replaced
-- with a better one must survive that: a write that changes `photo` without saying where it came from keeps the
-- better photo and records the provider's in photo_provider.
CREATE OR REPLACE FUNCTION public.pro_players_keep_better_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.photo IS DISTINCT FROM OLD.photo
     AND OLD.photo_source IS NOT NULL AND OLD.photo_source <> 'provider'
     AND NEW.photo_source IS NOT DISTINCT FROM OLD.photo_source THEN
    NEW.photo_provider := NEW.photo;
    NEW.photo := OLD.photo;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pro_players_keep_better_photo ON public.pro_players;
CREATE TRIGGER pro_players_keep_better_photo BEFORE UPDATE ON public.pro_players FOR EACH ROW EXECUTE FUNCTION public.pro_players_keep_better_photo();

CREATE INDEX IF NOT EXISTS pro_players_photo_todo_idx ON public.pro_players (photo_checked_at NULLS FIRST) WHERE NOT photo_blocked;
