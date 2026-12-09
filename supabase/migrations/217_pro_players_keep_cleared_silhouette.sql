-- 217 (2026-12-08): a silhouette pro-photos cleared stays cleared.
--
-- pro-photos clears the provider's grey silhouette (photo := NULL, photo_source NULL, photo_provider := the file's
-- address) so the site draws initials. Every provider sync that writes the player row put the same address back in
-- `photo`: 459 cleared on 2026-12-08 were back within hours, and the headshot audit counted them as real photos
-- (99.6% instead of 84.7%). The trigger now also refuses that write: the same provider address coming back onto a
-- checked, cleared row. pro-photos itself still sets a provider photo when the provider later puts a real face at
-- that address (it writes photo_source 'provider', which this rule lets through).
CREATE OR REPLACE FUNCTION public.pro_players_keep_better_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.photo IS DISTINCT FROM OLD.photo THEN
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
