--! Previous: sha1:01aeced9d7f855c2290ec9b5b71dbcd90e3b549a
--! Hash: sha1:e3b72137c650ed9b274491130cc8f5493a40ee34
--! Message: report-overlay-sources-acl-helpers

-- Overlay sources for published/draft report rendering: bypasses TOC/layer/source/output RLS
-- for layers referenced by a report the session can access, matching
-- report_overlay_source_refs_by_stable_ids used by Report.dependencies.
-- Scoped by project_id and guarded by session_is_admin / session_has_project_access.

DROP FUNCTION IF EXISTS public.report_overlay_sources_by_stable_ids(
  integer,
  text[],
  boolean
);

CREATE OR REPLACE FUNCTION public.report_overlay_sources_by_stable_ids(
  p_project_id integer,
  p_stable_ids text[],
  p_is_draft boolean
)
RETURNS TABLE (
  table_of_contents_item_id integer,
  stable_id text,
  source_url text,
  source_processing_job_id text,
  output_id integer,
  geostats jsonb,
  temporal jsonb,
  mapbox_gl_styles jsonb,
  contains_overlapping_features boolean,
  raster_band_count integer,
  vector_geometry_type text,
  feature_count integer,
  ai_best_label_column text,
  ai_best_category_column text,
  ai_best_numeric_column text,
  access_restricted boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT DISTINCT ON (items.stable_id)
    items.id,
    items.stable_id,
    coalesce(reporting_output.url, upstream.url),
    coalesce(reporting_output.source_processing_job_key, jobs.job_key, upstream.job_key),
    coalesce(reporting_output.id, upstream.output_id),
    sources.geostats,
    sources.temporal,
    layers.mapbox_gl_styles,
    coalesce(reporting_output.contains_overlapping_features, upstream.contains_overlapping_features),
    sources.raster_band_count,
    sources.vector_geometry_type,
    sources.feature_count,
    ai.best_label_column,
    ai.best_category_column,
    ai.best_numeric_column,
    NOT (
      session_is_admin(items.project_id)
      OR (
        session_has_project_access(items.project_id)
        AND NOT items.is_draft
        AND _session_has_toc_access(items.id)
      )
      OR items.data_library_template_id IS NOT NULL
    ) AS access_restricted
  FROM table_of_contents_items items
  JOIN data_layers layers ON layers.id = items.data_layer_id
  JOIN data_sources sources ON sources.id = layers.data_source_id
  LEFT JOIN LATERAL table_of_contents_items_reporting_output(items.*) AS reporting_output ON true
  LEFT JOIN LATERAL (
    SELECT spj.job_key
    FROM source_processing_jobs spj
    WHERE spj.data_source_id = sources.id
    ORDER BY spj.created_at DESC
    LIMIT 1
  ) jobs ON true
  -- OFFSET 0 keeps the gate a one-time filter, so the lookup only runs for
  -- items with neither an output nor a job.
  LEFT JOIN LATERAL (
    SELECT *
    FROM reporting_ref_from_same_url_source(sources.id)
    WHERE reporting_output.id IS NULL AND jobs.job_key IS NULL
    OFFSET 0
  ) upstream ON true
  LEFT JOIN ai_data_analyst_notes ai ON ai.data_source_id = sources.id
  WHERE
    items.stable_id = ANY(p_stable_ids)
    AND items.is_draft = p_is_draft
    AND items.project_id = p_project_id
    AND (
      session_is_admin(p_project_id)
      OR (NOT p_is_draft AND session_has_project_access(p_project_id))
    )
  ORDER BY
    items.stable_id,
    coalesce(reporting_output.id, upstream.output_id, 0) DESC;
$$;

COMMENT ON FUNCTION public.report_overlay_sources_by_stable_ids(
  integer,
  text[],
  boolean
) IS '@omit';

REVOKE ALL ON FUNCTION public.report_overlay_sources_by_stable_ids(
  integer,
  text[],
  boolean
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.report_overlay_sources_by_stable_ids(
  integer,
  text[],
  boolean
) TO anon;

CREATE OR REPLACE FUNCTION public.report_overlay_table_of_contents_item(
  p_project_id integer,
  p_item_id integer,
  p_is_draft boolean
)
RETURNS SETOF public.table_of_contents_items
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT items.*
  FROM table_of_contents_items items
  WHERE
    items.id = p_item_id
    AND items.project_id = p_project_id
    AND items.is_draft = p_is_draft
    AND (
      session_is_admin(p_project_id)
      OR (NOT p_is_draft AND session_has_project_access(p_project_id))
    )
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.report_overlay_table_of_contents_item(
  integer,
  integer,
  boolean
) IS '@omit';

REVOKE ALL ON FUNCTION public.report_overlay_table_of_contents_item(
  integer,
  integer,
  boolean
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.report_overlay_table_of_contents_item(
  integer,
  integer,
  boolean
) TO anon;

CREATE OR REPLACE FUNCTION public.report_overlay_data_upload_output(
  p_project_id integer,
  p_toc_item_id integer,
  p_output_id integer,
  p_is_draft boolean
)
RETURNS SETOF public.data_upload_outputs
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT o.*
  FROM data_upload_outputs o
  WHERE
    o.id = p_output_id
    AND is_reporting_type(o.type)
    AND (
      session_is_admin(p_project_id)
      OR (NOT p_is_draft AND session_has_project_access(p_project_id))
    )
    AND EXISTS (
      SELECT 1
      FROM table_of_contents_items items
      JOIN data_layers layers ON layers.id = items.data_layer_id
      LEFT JOIN LATERAL table_of_contents_items_reporting_output(items.*) AS reporting_output ON true
      LEFT JOIN LATERAL (
        SELECT *
        FROM reporting_ref_from_same_url_source(layers.data_source_id)
        WHERE reporting_output.id IS NULL
        OFFSET 0
      ) upstream ON true
      WHERE
        items.id = p_toc_item_id
        AND items.project_id = p_project_id
        AND items.is_draft = p_is_draft
        AND o.id = coalesce(reporting_output.id, upstream.output_id)
    )
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.report_overlay_data_upload_output(
  integer,
  integer,
  integer,
  boolean
) IS '@omit';

REVOKE ALL ON FUNCTION public.report_overlay_data_upload_output(
  integer,
  integer,
  integer,
  boolean
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.report_overlay_data_upload_output(
  integer,
  integer,
  integer,
  boolean
) TO anon;
