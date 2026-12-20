-- 218 (2026-12-19): one photo look per team.
--
-- Evan: a team's players should all have the same kind of picture, a different one only for a player who lacks it.
-- pro-photos used to stop at the first source that had a photo (club page, then Commons, then the provider), so most
-- squads mixed club photos, Commons game shots and the provider's studio headshots. It now keeps every source's
-- photo, decides each team's look (src/photos/teamLook.ts: the club's page when the team has one, else the
-- provider's headshots) and puts the look's photo in `photo` for every player who has one.
--   photo_club / photo_club_px        the club roster page's photo, stored in our bucket (any size that passes the judge)
--   photo_commons / photo_commons_px  the Wikidata (Commons) portrait, stored in our bucket (400 px or more)
--   photo_provider_px                 the provider photo's short side when it is a real face; NULL = silhouette or unjudged
-- `photo`, `photo_source` and `photo_px` keep their meaning (what is served, and where it came from).
ALTER TABLE public.pro_players
  ADD COLUMN IF NOT EXISTS photo_club text,
  ADD COLUMN IF NOT EXISTS photo_club_px smallint,
  ADD COLUMN IF NOT EXISTS photo_commons text,
  ADD COLUMN IF NOT EXISTS photo_commons_px smallint,
  ADD COLUMN IF NOT EXISTS photo_provider_px smallint;

-- What pro-photos stored before today (a few thousand rows; the WHERE keeps this off the 670k-row scan's worst case).
UPDATE public.pro_players SET photo_club = photo, photo_club_px = photo_px WHERE photo_source = 'club' AND photo IS NOT NULL AND photo_club IS NULL;
UPDATE public.pro_players SET photo_commons = photo, photo_commons_px = photo_px WHERE photo_source = 'commons' AND photo IS NOT NULL AND photo_commons IS NULL;
UPDATE public.pro_players SET photo_provider_px = photo_px WHERE photo_source = 'provider' AND photo IS NOT NULL AND photo_checked_at IS NOT NULL AND photo_provider_px IS NULL;

-- The trigger also lets through a photo from our own bucket: pro-photos moving a player between two stored photos
-- with the same source label (a club→club rewrite was reverted, and the bucket address pushed into photo_provider).
-- Provider syncs never write a bucket address, so their protection is unchanged.
CREATE OR REPLACE FUNCTION public.pro_players_keep_better_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.photo IS DISTINCT FROM OLD.photo
     AND (NEW.photo IS NULL OR position('/player-photos/' in NEW.photo) = 0) THEN
    -- A photo we stored (club, commons, submitted) is never overwritten by a provider sync.
    IF OLD.photo_source IS NOT NULL AND OLD.photo_source <> 'provider'
       AND NEW.photo_source IS NOT DISTINCT FROM OLD.photo_source THEN
      NEW.photo_provider := NEW.photo;
      NEW.photo := OLD.photo;
    -- The silhouette pro-photos cleared: the same provider file coming back from a sync stays out.
    ELSIF OLD.photo IS NULL AND OLD.photo_checked_at IS NOT NULL AND OLD.photo_source IS NULL
       AND NEW.photo_source IS NULL AND NEW.photo IS NOT DISTINCT FROM OLD.photo_provider THEN
      NEW.photo := NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
