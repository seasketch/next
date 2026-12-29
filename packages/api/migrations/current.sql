-- Enter migration here

-- Optional basemap layers are toggles. New ones should start hidden unless an
-- admin sets Default on. Existing rows keep the value already stored so
-- projects that rely on a layer being on (for example EEZ Boundaries) stay on.
ALTER TABLE public.optional_basemap_layers
  ALTER COLUMN default_visibility SET DEFAULT false;
