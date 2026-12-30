-- Phase 2: Data Tables v2 additive schema, enums, publish/copy updates,
-- v1 write-guards, visibility gating, and v2 configuration/compile mutations.

-- 1. Postgres enums for v2 data table configuration
DO $$
BEGIN
  CREATE TYPE public.overlay_data_table_within_replicate_op AS ENUM (
    'sum',
    'mean'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON TYPE public.overlay_data_table_within_replicate_op IS
  'How multiple observation rows inside the same replicate event are combined before averaging across replicates. sum sums counts/biomass per replicate (with surveyed zero-row replicates contributing 0); mean averages measurements per replicate (with surveyed zero-row replicates excluded as noValue).';

DO $$
BEGIN
  CREATE TYPE public.overlay_data_table_zero_population_mode AS ENUM (
    'any_missing_subjects',
    'filtered_subjects_only'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON TYPE public.overlay_data_table_zero_population_mode IS
  'Controls how surveyed-event zero-population is inferred for subjects without an observed row in an event. any_missing_subjects treats every surveyed event with at least one non-null measurement or zero-sentinel as surveyed for all subjects; filtered_subjects_only treats only events with a non-null row for that subject as surveyed (absent and explicit NULL rows remain unsurveyed).';

-- 2. Additive columns on overlay_data_tables
ALTER TABLE public.overlay_data_tables
  ADD COLUMN IF NOT EXISTS derived_product_version integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS derived_product_revision integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS derived_product_remote text,
  ADD COLUMN IF NOT EXISTS taxon_source_remote text,
  ADD COLUMN IF NOT EXISTS taxon_source_filename text,
  ADD COLUMN IF NOT EXISTS taxon_source_csv_remote text,
  ADD COLUMN IF NOT EXISTS taxon_product_revision integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS taxon_product_remote text,
  ADD COLUMN IF NOT EXISTS within_replicate_op public.overlay_data_table_within_replicate_op DEFAULT 'sum' NOT NULL,
  ADD COLUMN IF NOT EXISTS column_calculations jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS zero_population_mode public.overlay_data_table_zero_population_mode DEFAULT 'any_missing_subjects' NOT NULL,
  ADD COLUMN IF NOT EXISTS sentinel_rules jsonb DEFAULT '[]'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS exclusion_rules jsonb DEFAULT '[]'::jsonb NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'overlay_data_tables_derived_product_version_check'
  ) THEN
    ALTER TABLE public.overlay_data_tables
      ADD CONSTRAINT overlay_data_tables_derived_product_version_check CHECK (derived_product_version >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'overlay_data_tables_derived_product_revision_check'
  ) THEN
    ALTER TABLE public.overlay_data_tables
      ADD CONSTRAINT overlay_data_tables_derived_product_revision_check CHECK (derived_product_revision >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'overlay_data_tables_taxon_product_revision_check'
  ) THEN
    ALTER TABLE public.overlay_data_tables
      ADD CONSTRAINT overlay_data_tables_taxon_product_revision_check CHECK (taxon_product_revision >= 0);
  END IF;
END $$;

COMMENT ON COLUMN public.overlay_data_tables.derived_product_version IS
  'Schema version of the active derived query product: 0 = newly uploaded/uncompiled draft (hidden from non-admin end users), 1 = legacy v1 flat data.parquet product, 2 = compiled v2 star-schema product under derived_product_remote.';

COMMENT ON COLUMN public.overlay_data_tables.derived_product_revision IS
  'Monotonic compile revision for v2 derived products (0 until first v2 compile). Incremented on each compileV2 run so R2 artifacts live under an immutable prefix.';

COMMENT ON COLUMN public.overlay_data_tables.derived_product_remote IS
  'R2 directory prefix (r2://bucket/projects/<slug>/.../dataTables/<stableId>/v2/<rev>) holding the active v2 compiled artifacts (events.parquet, observations.parquet, surveyed.bin, column-stats.json, diagnostics.json, and optional organism sidecars). Null for v1 tables.';

COMMENT ON COLUMN public.overlay_data_tables.taxon_source_remote IS
  'R2 object URI for the persisted normalized taxonomy lookup table (taxon/taxon-source.parquet). Managed independently of observation table reprocessing.';

COMMENT ON COLUMN public.overlay_data_tables.taxon_source_filename IS
  'Original uploaded filename of the Taxonomic Table CSV (e.g. MLPA_kelpforest_taxon_table.10.csv) preserved for admin display and download.';

COMMENT ON COLUMN public.overlay_data_tables.taxon_source_csv_remote IS
  'R2 object URI for the preserved original Taxonomic Table CSV (taxon/original/<filename>) so admins can download or edit column assignments without re-uploading.';

COMMENT ON COLUMN public.overlay_data_tables.taxon_product_revision IS
  'Monotonic revision for independent taxonomy products (0 until first standalone classification). Incremented on each classification run so published copies keep referencing their immutable taxon/<rev>/ prefix.';

COMMENT ON COLUMN public.overlay_data_tables.taxon_product_remote IS
  'R2 directory prefix (r2://bucket/projects/<slug>/.../dataTables/<stableId>/taxon/<rev>) holding independent taxonomy sidecars (organism-catalog.parquet, organism-search.json, organism-preview.json).';

COMMENT ON COLUMN public.overlay_data_tables.within_replicate_op IS
  'v2 primary/fallback within-replicate aggregation operation (sum or mean), synced with the primary visualization column in column_calculations.';

COMMENT ON COLUMN public.overlay_data_tables.column_calculations IS
  'v2 per-value-column aggregation and optional weighting settings keyed by visualization column name: { "<col>": { "withinReplicateOp": "sum" | "mean", "weightColumn"?: "<col>", "acrossReplicateWeighting"?: "equal" | "weighted" } }.';

COMMENT ON COLUMN public.overlay_data_tables.zero_population_mode IS
  'v2 surveyed-event zero-population inference mode (any_missing_subjects or filtered_subjects_only).';

COMMENT ON COLUMN public.overlay_data_tables.sentinel_rules IS
  'v2 JSON array of sentinel rules ({ id, label?, column, values, effect: "zero" | "null", caseInsensitive? }) classifying effort-marker and aborted-event rows during compileV2.';

COMMENT ON COLUMN public.overlay_data_tables.exclusion_rules IS
  'v2 JSON array of compound row-exclusion rules ({ id, label?, conditions: [{ column, op, values?, value?, min?, max?, caseInsensitive? }] }) dropped before replicate aggregation during compileV2.';

COMMENT ON COLUMN public.overlay_data_tables.source_csv_filename IS
  'Original uploaded CSV filename preserved for admin download (served via originalCsvUrl with ?download=<source_csv_filename>). Null when the original CSV was not stored.';

-- 3. Update copy/publish/diff functions to preserve all 8 new columns

CREATE OR REPLACE FUNCTION public._publish_copy_draft_toc_item(
  p_draft_id integer,
  p_sort_index integer,
  p_z_index integer,
  p_path public.ltree
) RETURNS TABLE(new_toc_id integer, new_layer_id integer, draft_source_id integer)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  item table_of_contents_items;
  v_path ltree;
  v_parent_path ltree;
  v_interactivity_id int;
  v_layer_id int;
  v_source_id int;
  v_library text;
  acl_type access_control_list_type;
  acl_id int;
  orig_acl_id int;
begin
  select * into item from table_of_contents_items where id = p_draft_id and is_draft;
  if item.id is null then
    raise 'Draft table of contents item % not found', p_draft_id;
  end if;

  if p_sort_index is null then
    select coalesce(max(sort_index), -1) + 1 into p_sort_index
    from table_of_contents_items
    where project_id = item.project_id
      and not is_draft
      and parent_stable_id is not distinct from item.parent_stable_id;
  end if;

  if p_path is not null then
    v_path := p_path;
  elsif item.parent_stable_id is null then
    v_path := text2ltree(item.stable_id);
  else
    select path into v_parent_path
    from table_of_contents_items
    where project_id = item.project_id
      and not is_draft
      and stable_id = item.parent_stable_id;
    if v_parent_path is null then
      raise 'Published parent % is missing for %', item.parent_stable_id, item.stable_id;
    end if;
    v_path := v_parent_path || text2ltree(item.stable_id);
  end if;

  v_layer_id := null;
  v_source_id := null;
  if item.is_folder = false then
    select data_source_id into v_source_id
    from data_layers where id = item.data_layer_id;
    select data_library_template_id into v_library
    from data_sources where id = v_source_id;

    if p_z_index is null then
      select coalesce(max(dl.z_index), 0) + 1 into p_z_index
      from data_layers dl
      join table_of_contents_items t on t.data_layer_id = dl.id
      where t.project_id = item.project_id
        and not t.is_draft;
    end if;

    insert into interactivity_settings (
      type, short_template, long_template, cursor, title
    )
    select type, short_template, long_template, cursor, title
    from interactivity_settings
    where id = (
      select interactivity_settings_id from data_layers where id = item.data_layer_id
    )
    returning id into v_interactivity_id;

    insert into data_layers (
      project_id,
      data_source_id,
      source_layer,
      sublayer,
      sublayer_type,
      spatial_type,
      render_under,
      mapbox_gl_styles,
      interactivity_settings_id,
      z_index
    )
    select
      item.project_id,
      data_source_id,
      source_layer,
      sublayer,
      sublayer_type,
      spatial_type,
      render_under,
      mapbox_gl_styles,
      v_interactivity_id,
      p_z_index
    from data_layers
    where id = item.data_layer_id
    returning id into v_layer_id;
  end if;

  insert into table_of_contents_items (
    is_draft,
    project_id,
    path,
    stable_id,
    parent_stable_id,
    title,
    is_folder,
    show_radio_children,
    is_click_off_only,
    metadata,
    bounds,
    data_layer_id,
    sort_index,
    hide_children,
    geoprocessing_reference_id,
    translated_props,
    enable_download,
    enable_data_tables,
    data_table_join_column,
    copied_from_data_library_template_id,
    hide_arcgis_rest_link,
    data_source_type,
    original_source_upload_available,
    published_at
  ) values (
    false,
    item.project_id,
    v_path,
    item.stable_id,
    item.parent_stable_id,
    item.title,
    item.is_folder,
    item.show_radio_children,
    item.is_click_off_only,
    item.metadata,
    item.bounds,
    v_layer_id,
    p_sort_index,
    item.hide_children,
    item.geoprocessing_reference_id,
    item.translated_props,
    item.enable_download,
    item.enable_data_tables,
    item.data_table_join_column,
    item.copied_from_data_library_template_id,
    item.hide_arcgis_rest_link,
    item.data_source_type,
    item.original_source_upload_available,
    clock_timestamp()
  )
  returning id into new_toc_id;

  new_layer_id := v_layer_id;
  draft_source_id := case when v_library is null then v_source_id else null end;

  select type, id into acl_type, orig_acl_id
  from access_control_lists
  where table_of_contents_item_id = item.id;
  if acl_type is not null and acl_type <> 'public' then
    update access_control_lists
    set type = acl_type
    where table_of_contents_item_id = new_toc_id
    returning id into acl_id;
    if acl_type = 'group' then
      insert into access_control_list_groups (access_control_list_id, group_id)
      select acl_id, group_id
      from access_control_list_groups
      where access_control_list_id = orig_acl_id;
    end if;
  end if;

  insert into overlay_data_tables (
    table_of_contents_item_id,
    project_id,
    name,
    join_column,
    overlay_join_column,
    row_count,
    created_by,
    version,
    parquet_remote,
    parquet_url,
    column_stats_remote,
    visualization_columns,
    visualization_ops,
    calculation_mode,
    additional_replicate_identifiers,
    replicate_label,
    replicate_label_custom,
    within_replicate_operations,
    across_replicate_operations,
    subject_column,
    observation_detail_columns,
    coverage_mode,
    coverage_remote,
    effort_marker_values,
    excluded_values,
    required_filter_columns,
    hidden_filter_columns,
    filter_column_labels,
    temporal,
    organism,
    nodata_values,
    source_parquet_remote,
    stable_id,
    description,
    source_csv_filename,
    derived_product_version,
    derived_product_revision,
    derived_product_remote,
    taxon_source_remote,
    taxon_source_filename,
    taxon_source_csv_remote,
    taxon_product_revision,
    taxon_product_remote,
    within_replicate_op,
    column_calculations,
    zero_population_mode,
    sentinel_rules,
    exclusion_rules
  )
  select
    new_toc_id,
    odt.project_id,
    odt.name,
    odt.join_column,
    odt.overlay_join_column,
    odt.row_count,
    odt.created_by,
    odt.version,
    odt.parquet_remote,
    odt.parquet_url,
    odt.column_stats_remote,
    odt.visualization_columns,
    odt.visualization_ops,
    odt.calculation_mode,
    odt.additional_replicate_identifiers,
    odt.replicate_label,
    odt.replicate_label_custom,
    odt.within_replicate_operations,
    odt.across_replicate_operations,
    odt.subject_column,
    odt.observation_detail_columns,
    odt.coverage_mode,
    odt.coverage_remote,
    odt.effort_marker_values,
    odt.excluded_values,
    odt.required_filter_columns,
    odt.hidden_filter_columns,
    odt.filter_column_labels,
    odt.temporal,
    odt.organism,
    odt.nodata_values,
    odt.source_parquet_remote,
    odt.stable_id,
    odt.description,
    odt.source_csv_filename,
    odt.derived_product_version,
    odt.derived_product_revision,
    odt.derived_product_remote,
    odt.taxon_source_remote,
    odt.taxon_source_filename,
    odt.taxon_source_csv_remote,
    odt.taxon_product_revision,
    odt.taxon_product_remote,
    odt.within_replicate_op,
    odt.column_calculations,
    odt.zero_population_mode,
    odt.sentinel_rules,
    odt.exclusion_rules
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = item.id
    and odt.deleted_at is null;

  return next;
end;
$$;

CREATE OR REPLACE FUNCTION public.copy_table_of_contents_item_recursive(
  item_id integer,
  copy_data_source boolean,
  append_copy_to_name boolean,
  project_id integer,
  lpath public.ltree,
  parent_stable_id text
) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  copy_id int;
  child record;
  new_stable_id text;
  old_stable_id text;
  v_outer boolean;
begin
  v_outer := public.toc_has_changes_defer_begin();

  select stable_id into old_stable_id
  from table_of_contents_items
  where id = item_id;

  copy_id := copy_table_of_contents_item(
    item_id,
    copy_data_source,
    append_copy_to_name,
    project_id,
    lpath,
    parent_stable_id
  );

  -- copy_table_of_contents_item predates data tables and omits these TOC flags.
  update table_of_contents_items copied
  set enable_data_tables = source.enable_data_tables,
      data_table_join_column = source.data_table_join_column
  from table_of_contents_items source
  where copied.id = copy_id
    and source.id = item_id;

  -- Duplicate active tables onto the copied draft layer. Artifact remotes are
  -- shared until a table is replaced or reprocessed, so sidecar deletion must
  -- remain reference-aware.
  insert into overlay_data_tables (
    table_of_contents_item_id,
    project_id,
    name,
    join_column,
    overlay_join_column,
    row_count,
    created_by,
    version,
    parquet_remote,
    parquet_url,
    column_stats_remote,
    visualization_columns,
    visualization_ops,
    calculation_mode,
    additional_replicate_identifiers,
    replicate_label,
    replicate_label_custom,
    within_replicate_operations,
    across_replicate_operations,
    subject_column,
    observation_detail_columns,
    coverage_mode,
    coverage_remote,
    effort_marker_values,
    excluded_values,
    required_filter_columns,
    hidden_filter_columns,
    filter_column_labels,
    temporal,
    organism,
    nodata_values,
    source_parquet_remote,
    description,
    source_csv_filename,
    derived_product_version,
    derived_product_revision,
    derived_product_remote,
    taxon_source_remote,
    taxon_source_filename,
    taxon_source_csv_remote,
    taxon_product_revision,
    taxon_product_remote,
    within_replicate_op,
    column_calculations,
    zero_population_mode,
    sentinel_rules,
    exclusion_rules
  )
  select
    copy_id,
    copy_table_of_contents_item_recursive.project_id,
    odt.name,
    odt.join_column,
    odt.overlay_join_column,
    odt.row_count,
    coalesce(
      nullif(current_setting('session.user_id', true), '')::integer,
      odt.created_by
    ),
    odt.version,
    odt.parquet_remote,
    odt.parquet_url,
    odt.column_stats_remote,
    odt.visualization_columns,
    odt.visualization_ops,
    odt.calculation_mode,
    odt.additional_replicate_identifiers,
    odt.replicate_label,
    odt.replicate_label_custom,
    odt.within_replicate_operations,
    odt.across_replicate_operations,
    odt.subject_column,
    odt.observation_detail_columns,
    odt.coverage_mode,
    odt.coverage_remote,
    odt.effort_marker_values,
    odt.excluded_values,
    odt.required_filter_columns,
    odt.hidden_filter_columns,
    odt.filter_column_labels,
    odt.temporal,
    odt.organism,
    odt.nodata_values,
    odt.source_parquet_remote,
    odt.description,
    odt.source_csv_filename,
    odt.derived_product_version,
    odt.derived_product_revision,
    odt.derived_product_remote,
    odt.taxon_source_remote,
    odt.taxon_source_filename,
    odt.taxon_source_csv_remote,
    odt.taxon_product_revision,
    odt.taxon_product_remote,
    odt.within_replicate_op,
    odt.column_calculations,
    odt.zero_population_mode,
    odt.sentinel_rules,
    odt.exclusion_rules
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = item_id
    and odt.deleted_at is null;

  select stable_id into new_stable_id
  from table_of_contents_items
  where id = copy_id;

  for child in
    select *
    from table_of_contents_items
    where table_of_contents_items.parent_stable_id = old_stable_id
      and is_draft = true
  loop
    perform copy_table_of_contents_item_recursive(
      child.id,
      copy_data_source,
      false,
      project_id,
      lpath || new_stable_id,
      new_stable_id
    );
  end loop;

  perform public.toc_has_changes_defer_end(
    v_outer,
    copy_table_of_contents_item_recursive.project_id
  );
  return copy_id;
end;
$$;

CREATE OR REPLACE FUNCTION public._publishable_data_tables(p_toc_id integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'stable_id', odt.stable_id,
        'name', odt.name,
        'join_column', odt.join_column,
        'overlay_join_column', odt.overlay_join_column,
        'row_count', odt.row_count,
        'version', odt.version,
        'parquet_remote', odt.parquet_remote,
        'parquet_url', odt.parquet_url,
        'column_stats_remote', odt.column_stats_remote,
        'visualization_columns', odt.visualization_columns,
        'visualization_ops', odt.visualization_ops,
        'calculation_mode', odt.calculation_mode,
        'additional_replicate_identifiers', odt.additional_replicate_identifiers,
        'replicate_label', odt.replicate_label,
        'replicate_label_custom', odt.replicate_label_custom,
        'within_replicate_operations', odt.within_replicate_operations,
        'across_replicate_operations', odt.across_replicate_operations,
        'subject_column', odt.subject_column,
        'observation_detail_columns', odt.observation_detail_columns,
        'coverage_mode', odt.coverage_mode,
        'coverage_remote', odt.coverage_remote,
        'effort_marker_values', odt.effort_marker_values,
        'excluded_values', odt.excluded_values,
        'required_filter_columns', odt.required_filter_columns,
        'hidden_filter_columns', odt.hidden_filter_columns,
        'filter_column_labels', odt.filter_column_labels,
        'temporal', odt.temporal,
        'organism', odt.organism,
        'nodata_values', odt.nodata_values,
        'source_parquet_remote', odt.source_parquet_remote,
        'description', odt.description,
        'source_csv_filename', odt.source_csv_filename,
        'derived_product_version', odt.derived_product_version,
        'derived_product_revision', odt.derived_product_revision,
        'derived_product_remote', odt.derived_product_remote,
        'taxon_source_remote', odt.taxon_source_remote,
        'taxon_source_filename', odt.taxon_source_filename,
        'taxon_source_csv_remote', odt.taxon_source_csv_remote,
        'taxon_product_revision', odt.taxon_product_revision,
        'taxon_product_remote', odt.taxon_product_remote,
        'within_replicate_op', odt.within_replicate_op,
        'column_calculations', odt.column_calculations,
        'zero_population_mode', odt.zero_population_mode,
        'sentinel_rules', odt.sentinel_rules,
        'exclusion_rules', odt.exclusion_rules
      )
      order by odt.stable_id
    ),
    '[]'::jsonb
  )
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = p_toc_id
    and odt.deleted_at is null;
$$;

-- 4. Tag existing v1 rows without copying stale v1 config into v2 columns,
--    then recompute draft_table_of_contents_has_changes so the row-level
--    AFTER UPDATE trigger does not leave false "Unpublished changes" flags.
DO $$
DECLARE
  v_pid integer;
  v_affected_pids integer[];
BEGIN
  WITH updated AS (
    UPDATE public.overlay_data_tables
    SET derived_product_version = 1
    WHERE parquet_remote IS NOT NULL
      AND derived_product_version = 0
    RETURNING project_id
  )
  SELECT array_agg(DISTINCT project_id)
  INTO v_affected_pids
  FROM updated;

  IF v_affected_pids IS NOT NULL THEN
    FOREACH v_pid IN ARRAY v_affected_pids LOOP
      PERFORM public.refresh_draft_table_of_contents_has_changes(v_pid);
    END LOOP;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.complete_overlay_data_table_upload(
  job_id uuid,
  p_name text,
  p_join_column text,
  p_overlay_join_column text,
  p_row_count integer,
  p_parquet_remote text,
  p_column_stats_remote text,
  p_temporal jsonb DEFAULT NULL::jsonb,
  p_nodata_values jsonb DEFAULT NULL::jsonb,
  p_source_parquet_remote text DEFAULT NULL::text,
  p_source_csv_filename text DEFAULT NULL::text
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
AS $_$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  new_row overlay_data_tables;
  old_row overlay_data_tables;
  editor_id int;
  new_version int := 1;
  next_nodata jsonb;
  next_derived_version int;
begin
  select * into upload
  from overlay_data_table_uploads
  where project_background_job_id = job_id;
  if upload is null then
    raise exception 'Upload not found for job';
  end if;

  select * into job from project_background_jobs where id = job_id;
  -- Don't resurrect a job that already timed out or was cancelled.
  if job.state not in ('queued', 'running') then
    raise exception 'Job is no longer active (state: %)', job.state;
  end if;

  if upload.replace_overlay_data_table_id is not null then
    select * into old_row
    from overlay_data_tables
    where id = upload.replace_overlay_data_table_id
      and deleted_at is null;
    if old_row is null then
      raise exception 'Replace target no longer active';
    end if;
    new_version := old_row.version + 1;
    update overlay_data_tables
    set deleted_at = now(), updated_at = now()
    where id = old_row.id;
  end if;

  next_nodata := coalesce(p_nodata_values, old_row.nodata_values, '[]'::jsonb);
  if jsonb_typeof(next_nodata) <> 'array' then
    next_nodata := '[]'::jsonb;
  end if;

  -- Legacy v1 upload/replace/reprocess always writes a v1 flat data.parquet
  -- product (derived_product_version = 1) unless processing_options explicitly
  -- requests an uncompiled v2 draft (initialDerivedProductVersion = 0).
  next_derived_version := case
    when upload.processing_options->>'initialDerivedProductVersion' = '0' then 0
    else 1
  end;

  insert into overlay_data_tables (
    table_of_contents_item_id,
    project_id,
    name,
    join_column,
    overlay_join_column,
    row_count,
    created_by,
    version,
    parquet_remote,
    parquet_url,
    column_stats_remote,
    visualization_columns,
    visualization_ops,
    calculation_mode,
    additional_replicate_identifiers,
    replicate_label,
    replicate_label_custom,
    within_replicate_operations,
    across_replicate_operations,
    subject_column,
    observation_detail_columns,
    coverage_mode,
    coverage_remote,
    effort_marker_values,
    excluded_values,
    required_filter_columns,
    hidden_filter_columns,
    filter_column_labels,
    stable_id,
    temporal,
    organism,
    nodata_values,
    source_parquet_remote,
    description,
    source_csv_filename,
    derived_product_version,
    derived_product_revision,
    derived_product_remote,
    taxon_source_remote,
    taxon_source_filename,
    taxon_source_csv_remote,
    taxon_product_revision,
    taxon_product_remote,
    within_replicate_op,
    column_calculations,
    zero_population_mode,
    sentinel_rules,
    exclusion_rules
  ) values (
    upload.table_of_contents_item_id,
    job.project_id,
    p_name,
    p_join_column,
    p_overlay_join_column,
    p_row_count,
    coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::integer),
    new_version,
    p_parquet_remote,
    overlay_data_table_parquet_public_url(p_parquet_remote),
    p_column_stats_remote,
    coalesce(old_row.visualization_columns, '{}'),
    coalesce(old_row.visualization_ops, '{mean}'),
    coalesce(old_row.calculation_mode, 'simple'),
    coalesce(old_row.additional_replicate_identifiers, '{}'),
    coalesce(old_row.replicate_label, 'replicate'),
    old_row.replicate_label_custom,
    coalesce(old_row.within_replicate_operations, '{}'::jsonb),
    coalesce(old_row.across_replicate_operations, '{}'::jsonb),
    old_row.subject_column,
    coalesce(old_row.observation_detail_columns, '{}'),
    coalesce(old_row.coverage_mode, 'all_surveyed'),
    case
      when old_row.coverage_remote is not null
        then regexp_replace(p_parquet_remote, '/[^/]+$', '/coverage.json')
      else null
    end,
    coalesce(old_row.effort_marker_values, '{}'),
    coalesce(old_row.excluded_values, '{}'::jsonb),
    coalesce(old_row.required_filter_columns, '{}'),
    coalesce(old_row.hidden_filter_columns, '{}'),
    coalesce(old_row.filter_column_labels, '{}'::jsonb),
    coalesce(old_row.stable_id, uuid_generate_v4()),
    p_temporal,
    old_row.organism,
    next_nodata,
    coalesce(p_source_parquet_remote, old_row.source_parquet_remote, p_parquet_remote),
    old_row.description,
    case
      when p_source_csv_filename is null
           and upload.reprocess_of_overlay_data_table_id is not null
        then old_row.source_csv_filename
      else nullif(btrim(p_source_csv_filename), '')
    end,
    next_derived_version,
    0,
    null,
    old_row.taxon_source_remote,
    old_row.taxon_source_filename,
    old_row.taxon_source_csv_remote,
    coalesce(old_row.taxon_product_revision, 0),
    old_row.taxon_product_remote,
    coalesce(old_row.within_replicate_op, 'sum'::public.overlay_data_table_within_replicate_op),
    coalesce(old_row.column_calculations, '{}'::jsonb),
    coalesce(old_row.zero_population_mode, 'any_missing_subjects'::public.overlay_data_table_zero_population_mode),
    coalesce(old_row.sentinel_rules, '[]'::jsonb),
    coalesce(old_row.exclusion_rules, '[]'::jsonb)
  ) returning * into new_row;

  if upload.replace_overlay_data_table_id is not null then
    update overlay_data_tables
    set replaced_by_id = new_row.id, updated_at = now()
    where id = old_row.id;

    editor_id := coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::int);
    if editor_id is not null then
      if upload.reprocess_of_overlay_data_table_id is not null
         and upload.nodata_config is not null then
        perform record_changelog(
          new_row.project_id,
          editor_id,
          'overlay_data_table',
          new_row.id,
          'data_table:nodata'::change_log_field_group,
          jsonb_build_object(
            'name', old_row.name,
            'version', old_row.version,
            'id', old_row.id,
            'nodata_values', old_row.nodata_values,
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote),
            'source_csv_filename', old_row.source_csv_filename
          ),
          jsonb_build_object(
            'name', new_row.name,
            'version', new_row.version,
            'id', new_row.id,
            'nodata_values', new_row.nodata_values
          ),
          null, null,
          jsonb_build_object(
            'table_of_contents_item_id', new_row.table_of_contents_item_id,
            'reprocessed', true
          )
        );
      elsif upload.reprocess_of_overlay_data_table_id is not null then
        perform record_changelog(
          new_row.project_id,
          editor_id,
          'overlay_data_table',
          new_row.id,
          'data_table:temporal'::change_log_field_group,
          jsonb_build_object(
            'name', old_row.name,
            'version', old_row.version,
            'id', old_row.id,
            'temporal', old_row.temporal,
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote),
            'source_csv_filename', old_row.source_csv_filename
          ),
          jsonb_build_object(
            'name', new_row.name,
            'version', new_row.version,
            'id', new_row.id,
            'temporal', new_row.temporal
          ),
          null, null,
          jsonb_build_object(
            'table_of_contents_item_id', new_row.table_of_contents_item_id,
            'reprocessed', true
          )
        );
      else
        perform record_changelog(
          new_row.project_id,
          editor_id,
          'overlay_data_table',
          new_row.id,
          'data_table:replaced'::change_log_field_group,
          jsonb_build_object(
            'name', old_row.name,
            'version', old_row.version,
            'id', old_row.id,
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote),
            'source_csv_filename', old_row.source_csv_filename
          ),
          jsonb_build_object('name', new_row.name, 'version', new_row.version, 'id', new_row.id),
          null, null,
          jsonb_build_object('table_of_contents_item_id', new_row.table_of_contents_item_id)
        );
      end if;
    end if;
  else
    editor_id := coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::int);
    if editor_id is not null then
      perform record_changelog(
        new_row.project_id,
        editor_id,
        'overlay_data_table',
        new_row.id,
        'data_table:created'::change_log_field_group,
        '{}'::jsonb,
        jsonb_build_object('name', new_row.name, 'version', new_row.version),
        null, null,
        jsonb_build_object('table_of_contents_item_id', new_row.table_of_contents_item_id)
      );
    end if;
  end if;

  update project_background_jobs
  set state = 'complete', progress = 1, progress_message = 'complete', error_message = null
  where id = job_id;

  return new_row;
end;
$_$;

-- 5. End-user visibility gating (hide derived_product_version = 0 from non-admins)

CREATE OR REPLACE FUNCTION public.table_of_contents_items_overlay_data_tables(
  item public.table_of_contents_items
) RETURNS SETOF public.overlay_data_tables
  LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  select odt.*
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = item.id
    and odt.deleted_at is null
    and (
      session_is_admin(item.project_id)
      or (
        item.is_draft = false
        and odt.derived_product_version > 0
        and _session_on_toc_item_acl(item.path)
      )
    );
$$;

DROP POLICY overlay_data_tables_select ON public.overlay_data_tables;
CREATE POLICY overlay_data_tables_select ON public.overlay_data_tables
  FOR SELECT
  USING (
    public.session_is_admin(project_id)
    OR (
      derived_product_version > 0
      AND EXISTS (
        SELECT 1
        FROM public.table_of_contents_items toc
        WHERE toc.id = overlay_data_tables.table_of_contents_item_id
          AND toc.is_draft = false
          AND public._session_on_toc_item_acl(toc.path)
      )
    )
  );

-- 6. v1 coexistence write-guards (reject legacy v1 edit mutations on v2 rows)

CREATE OR REPLACE FUNCTION public.set_overlay_data_table_visualization_settings(
  table_id integer,
  visualization_columns text[],
  visualization_ops text[],
  required_filter_columns text[] DEFAULT '{}'::text[],
  hidden_filter_columns text[] DEFAULT '{}'::text[],
  filter_column_labels jsonb DEFAULT '{}'::jsonb,
  calculation_mode text DEFAULT 'simple'::text,
  additional_replicate_identifiers text[] DEFAULT '{}'::text[],
  replicate_label text DEFAULT 'replicate'::text,
  replicate_label_custom text DEFAULT NULL::text,
  within_replicate_operations jsonb DEFAULT '{}'::jsonb,
  across_replicate_operations jsonb DEFAULT '{}'::jsonb,
  subject_column text DEFAULT NULL::text,
  observation_detail_columns text[] DEFAULT '{}'::text[],
  coverage_mode text DEFAULT 'all_surveyed'::text,
  effort_marker_values text[] DEFAULT '{}'::text[],
  excluded_values jsonb DEFAULT '{}'::jsonb
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
AS $$
declare
  row overlay_data_tables;
  old_columns text[];
  old_ops text[];
  old_required text[];
  old_hidden text[];
  old_labels jsonb;
  old_mode text;
  old_identifiers text[];
  old_label text;
  old_label_custom text;
  old_within jsonb;
  old_across jsonb;
  old_subject text;
  old_details text[];
  old_coverage text;
  old_markers text[];
  old_excluded jsonb;
  editor_id int;
  invalid_ops text[];
  new_required text[];
  new_hidden text[];
  new_labels jsonb;
  new_mode text;
  new_identifiers text[];
  new_label text;
  new_label_custom text;
  new_within jsonb;
  new_across jsonb;
  new_subject text;
  new_details text[];
  new_coverage text;
  new_markers text[];
  new_excluded jsonb;
  bad_within text;
  bad_across text;
  marker_overlap text;
begin
  select * into row from overlay_data_tables where id = table_id and deleted_at is null;
  if row is null then
    raise exception 'Active data table not found';
  end if;
  if not session_is_admin(row.project_id) then
    raise exception 'permission denied';
  end if;
  if not exists (
    select 1 from table_of_contents_items
    where id = row.table_of_contents_item_id and is_draft = true
  ) then
    raise exception 'Can only update visualization settings on draft layers';
  end if;
  if row.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use saveOverlayDataTableV2Config instead';
  end if;

  select array_agg(op) into invalid_ops
  from unnest(coalesce(set_overlay_data_table_visualization_settings.visualization_ops, '{}')) op
  where op not in ('count', 'sum', 'mean', 'min', 'max', 'median');
  if invalid_ops is not null and array_length(invalid_ops, 1) > 0 then
    raise exception 'Invalid visualization op(s): %', array_to_string(invalid_ops, ', ');
  end if;

  if set_overlay_data_table_visualization_settings.filter_column_labels is not null
     and jsonb_typeof(set_overlay_data_table_visualization_settings.filter_column_labels) is distinct from 'object' then
    raise exception 'filter_column_labels must be a JSON object';
  end if;

  new_mode := coalesce(set_overlay_data_table_visualization_settings.calculation_mode, 'simple');
  if new_mode not in ('simple', 'replicates') then
    raise exception 'Invalid calculation_mode: %', new_mode;
  end if;

  select coalesce(array_agg(distinct c order by c), '{}')
    into new_identifiers
  from unnest(coalesce(set_overlay_data_table_visualization_settings.additional_replicate_identifiers, '{}')) as t(c)
  where c is not null and btrim(c) <> '';

  new_label := coalesce(set_overlay_data_table_visualization_settings.replicate_label, 'replicate');
  if new_label not in ('replicate', 'transect', 'quadrat', 'station', 'camera', 'sample', 'custom') then
    raise exception 'Invalid replicate_label: %', new_label;
  end if;
  new_label_custom := nullif(btrim(coalesce(set_overlay_data_table_visualization_settings.replicate_label_custom, '')), '');
  if new_label <> 'custom' then
    new_label_custom := null;
  elsif new_label_custom is not null and char_length(new_label_custom) > 40 then
    raise exception 'replicate_label_custom is too long';
  end if;

  if set_overlay_data_table_visualization_settings.within_replicate_operations is not null
     and jsonb_typeof(set_overlay_data_table_visualization_settings.within_replicate_operations) is distinct from 'object' then
    raise exception 'within_replicate_operations must be a JSON object';
  end if;
  if set_overlay_data_table_visualization_settings.across_replicate_operations is not null
     and jsonb_typeof(set_overlay_data_table_visualization_settings.across_replicate_operations) is distinct from 'object' then
    raise exception 'across_replicate_operations must be a JSON object';
  end if;

  select string_agg(key, ', ') into bad_within
  from jsonb_each_text(coalesce(set_overlay_data_table_visualization_settings.within_replicate_operations, '{}'::jsonb)) as ops(key, val)
  where val not in ('sum', 'mean', 'min', 'max');
  if bad_within is not null then
    raise exception 'Invalid within-replicate op for: %', bad_within;
  end if;

  select string_agg(entry.key, ', ') into bad_across
  from jsonb_each(coalesce(set_overlay_data_table_visualization_settings.across_replicate_operations, '{}'::jsonb)) as entry(key, val)
  where jsonb_typeof(val) <> 'array'
     or jsonb_array_length(val) = 0
     or exists (
       select 1 from jsonb_array_elements_text(val) op
       where op not in ('sum', 'mean', 'min', 'max')
     );
  if bad_across is not null then
    raise exception 'Invalid across-replicate ops for: %', bad_across;
  end if;

  new_within := coalesce(set_overlay_data_table_visualization_settings.within_replicate_operations, '{}'::jsonb);
  new_across := coalesce(set_overlay_data_table_visualization_settings.across_replicate_operations, '{}'::jsonb);

  new_subject := nullif(btrim(coalesce(set_overlay_data_table_visualization_settings.subject_column, '')), '');
  if row.organism is not null and coalesce(row.organism->>'column', '') <> '' then
    if new_subject is distinct from row.organism->>'column' then
      raise exception 'subject_column must equal organism.column';
    end if;
  end if;

  select coalesce(array_agg(distinct c order by c), '{}')
    into new_details
  from unnest(coalesce(set_overlay_data_table_visualization_settings.observation_detail_columns, '{}')) as t(c)
  where c is not null and btrim(c) <> '';

  new_coverage := coalesce(set_overlay_data_table_visualization_settings.coverage_mode, 'all_surveyed');
  if new_coverage not in ('all_surveyed', 'rows_only', 'coverage_file') then
    raise exception 'Invalid coverage_mode: %', new_coverage;
  end if;

  select coalesce(array_agg(distinct c order by c), '{}')
    into new_markers
  from unnest(coalesce(set_overlay_data_table_visualization_settings.effort_marker_values, '{}')) as t(c)
  where c is not null and btrim(c) <> '';

  if set_overlay_data_table_visualization_settings.excluded_values is not null
     and jsonb_typeof(set_overlay_data_table_visualization_settings.excluded_values) is distinct from 'object' then
    raise exception 'excluded_values must be a JSON object';
  end if;
  if exists (
    select 1
    from jsonb_each(coalesce(set_overlay_data_table_visualization_settings.excluded_values, '{}'::jsonb)) as entry(key, val)
    where jsonb_typeof(val) <> 'array'
       or exists (
         select 1 from jsonb_array_elements(val) item
         where jsonb_typeof(item) <> 'string' or btrim(item #>> '{}') = ''
       )
  ) then
    raise exception 'excluded_values values must be arrays of non-empty strings';
  end if;
  select coalesce(jsonb_object_agg(key, vals), '{}'::jsonb)
    into new_excluded
  from (
    select entry.key, jsonb_agg(distinct btrim(item #>> '{}') order by btrim(item #>> '{}')) as vals
    from jsonb_each(coalesce(set_overlay_data_table_visualization_settings.excluded_values, '{}'::jsonb)) as entry(key, val)
    cross join lateral jsonb_array_elements(val) item
    where btrim(entry.key) <> ''
    group by entry.key
  ) cleaned;
  new_excluded := coalesce(new_excluded, '{}'::jsonb);

  if new_subject is distinct from row.subject_column then
    if row.coverage_remote is not null then
      raise exception 'subject_column cannot change while a coverage file is attached';
    end if;
    if coalesce(array_length(new_markers, 1), 0) > 0 then
      raise exception 'subject_column cannot change while nothing-seen rows are configured';
    end if;
    if row.subject_column is not null and new_excluded ? row.subject_column then
      raise exception 'subject_column cannot change while rows to ignore reference it';
    end if;
  end if;

  select string_agg(distinct marker, ', ')
    into marker_overlap
  from unnest(new_markers) marker
  where exists (
    select 1
    from jsonb_each(new_excluded) as entry(key, val)
    where val ? marker
  );
  if marker_overlap is not null then
    raise exception 'A value cannot be both a nothing-seen row and a row to ignore: %', marker_overlap;
  end if;

  select coalesce(array_agg(c order by ordinality), '{}')
    into new_required
  from unnest(coalesce(set_overlay_data_table_visualization_settings.required_filter_columns, '{}')) with ordinality as t(c, ordinality)
  where c is not null and c <> '';

  select coalesce(array_agg(c order by ordinality), '{}')
    into new_hidden
  from unnest(coalesce(set_overlay_data_table_visualization_settings.hidden_filter_columns, '{}')) with ordinality as t(c, ordinality)
  where c is not null and c <> ''
    and not (c = any(new_required));

  select coalesce(
    (
      select jsonb_object_agg(key, trim(val))
      from jsonb_each_text(
        coalesce(set_overlay_data_table_visualization_settings.filter_column_labels, '{}'::jsonb)
      ) as labels(key, val)
      where length(key) > 0 and length(trim(val)) > 0
    ),
    '{}'::jsonb
  ) into new_labels;

  old_columns := row.visualization_columns;
  old_ops := row.visualization_ops;
  old_required := row.required_filter_columns;
  old_hidden := row.hidden_filter_columns;
  old_labels := row.filter_column_labels;
  old_mode := row.calculation_mode;
  old_identifiers := row.additional_replicate_identifiers;
  old_label := row.replicate_label;
  old_label_custom := row.replicate_label_custom;
  old_within := row.within_replicate_operations;
  old_across := row.across_replicate_operations;
  old_subject := row.subject_column;
  old_details := row.observation_detail_columns;
  old_coverage := row.coverage_mode;
  old_markers := row.effort_marker_values;
  old_excluded := row.excluded_values;

  update overlay_data_tables
  set visualization_columns = coalesce(set_overlay_data_table_visualization_settings.visualization_columns, '{}'),
      visualization_ops = coalesce(set_overlay_data_table_visualization_settings.visualization_ops, '{}'),
      required_filter_columns = new_required,
      hidden_filter_columns = new_hidden,
      filter_column_labels = new_labels,
      calculation_mode = new_mode,
      additional_replicate_identifiers = new_identifiers,
      replicate_label = new_label,
      replicate_label_custom = new_label_custom,
      within_replicate_operations = new_within,
      across_replicate_operations = new_across,
      subject_column = new_subject,
      observation_detail_columns = new_details,
      coverage_mode = new_coverage,
      effort_marker_values = new_markers,
      excluded_values = new_excluded,
      updated_at = now()
  where id = table_id
  returning * into row;

  editor_id := nullif(current_setting('session.user_id', true), '')::int;
  if editor_id is not null then
    perform record_changelog(
      row.project_id,
      editor_id,
      'overlay_data_table',
      row.id,
      'data_table:visualization_settings_updated'::change_log_field_group,
      jsonb_build_object(
        'name', row.name,
        'version', row.version,
        'visualizationColumns', old_columns,
        'visualizationOps', old_ops,
        'requiredFilterColumns', old_required,
        'hiddenFilterColumns', old_hidden,
        'filterColumnLabels', old_labels,
        'calculationMode', old_mode,
        'additionalReplicateIdentifiers', old_identifiers,
        'replicateLabel', old_label,
        'replicateLabelCustom', old_label_custom,
        'withinReplicateOperations', old_within,
        'acrossReplicateOperations', old_across,
        'subjectColumn', old_subject,
        'observationDetailColumns', old_details,
        'coverageMode', old_coverage,
        'effortMarkerValues', old_markers,
        'excludedValues', old_excluded
      ),
      jsonb_build_object(
        'name', row.name,
        'version', row.version,
        'visualizationColumns', row.visualization_columns,
        'visualizationOps', row.visualization_ops,
        'requiredFilterColumns', row.required_filter_columns,
        'hiddenFilterColumns', row.hidden_filter_columns,
        'filterColumnLabels', row.filter_column_labels,
        'calculationMode', row.calculation_mode,
        'additionalReplicateIdentifiers', row.additional_replicate_identifiers,
        'replicateLabel', row.replicate_label,
        'replicateLabelCustom', row.replicate_label_custom,
        'withinReplicateOperations', row.within_replicate_operations,
        'acrossReplicateOperations', row.across_replicate_operations,
        'subjectColumn', row.subject_column,
        'observationDetailColumns', row.observation_detail_columns,
        'coverageMode', row.coverage_mode,
        'effortMarkerValues', row.effort_marker_values,
        'excludedValues', row.excluded_values
      ),
      null, null,
      jsonb_build_object('table_of_contents_item_id', row.table_of_contents_item_id, 'version', row.version)
    );
  end if;
  return row;
end;
$$;

CREATE OR REPLACE FUNCTION public.create_overlay_data_table_reprocess(
  table_id integer,
  temporal_config jsonb DEFAULT NULL::jsonb,
  nodata_config jsonb DEFAULT NULL::jsonb,
  cluster_only boolean DEFAULT false
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  tbl overlay_data_tables;
  pid int;
  geostats jsonb;
  join_col text;
  enabled boolean;
  job_title text;
begin
  select * into tbl from overlay_data_tables where id = table_id and deleted_at is null;
  if tbl is null then
    raise exception 'Data table not found or not active';
  end if;
  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = tbl.table_of_contents_item_id and is_draft = true and is_folder = false;
  if pid is null then
    raise exception 'Can only reprocess data tables on draft layers';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if tbl.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use saveOverlayDataTableV2Config instead';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;
  if temporal_config is not null then
    if jsonb_typeof(temporal_config) <> 'object' then
      raise exception 'temporal_config must be an object';
    end if;
    if temporal_config->'sourceColumns' is null then
      raise exception 'temporal_config.sourceColumns is required';
    end if;
  end if;
  if nodata_config is not null then
    if jsonb_typeof(nodata_config) <> 'object' then
      raise exception 'nodata_config must be an object';
    end if;
    if jsonb_typeof(nodata_config->'values') <> 'array' then
      raise exception 'nodata_config.values must be an array';
    end if;
  end if;
  if temporal_config is null and nodata_config is null and not coalesce(cluster_only, false) then
    raise exception 'temporal_config or nodata_config is required';
  end if;
  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = tbl.table_of_contents_item_id;
  if geostats is null then
    raise exception 'Overlay layer has no geostats';
  end if;
  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where odtu.replace_overlay_data_table_id = tbl.id
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or reprocess for this data table';
  end if;
  if coalesce(cluster_only, false) then
    job_title := 'Reindex data table ' || tbl.name;
  elsif nodata_config is not null and temporal_config is null then
    job_title := 'Reprocess data table no-data ' || tbl.name;
  elsif temporal_config is not null and nodata_config is null then
    job_title := 'Reprocess data table temporal ' || tbl.name;
  else
    job_title := 'Reprocess data table ' || tbl.name;
  end if;
  insert into project_background_jobs (
    project_id, title, user_id, type, timeout_at
  ) values (
    pid,
    job_title,
    nullif(current_setting('session.user_id', true), '')::integer,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;
  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id,
    temporal_config,
    nodata_config
  ) values (
    job.id,
    tbl.table_of_contents_item_id,
    'reprocess-' || tbl.stable_id::text || '.parquet',
    'application/vnd.apache.parquet',
    jsonb_build_object(
      'joinColumn', tbl.join_column,
      'overlayJoinColumn', tbl.overlay_join_column,
      'name', tbl.name,
      'clusterOnly', coalesce(cluster_only, false),
      'replicateColumns', to_jsonb(tbl.additional_replicate_identifiers),
      'subjectColumn', tbl.subject_column
    ),
    geostats,
    coalesce(join_col, tbl.overlay_join_column),
    tbl.id,
    tbl.id,
    temporal_config,
    nodata_config
  ) returning * into upload;
  update project_background_jobs
  set state = 'running', progress_message = 'queued', started_at = now(),
      timeout_at = timezone('utc', now()) + interval '60 seconds'
  where id = job.id;
  perform graphile_worker.add_job(
    'processDataTableUpload',
    json_build_object('jobId', job.id),
    max_attempts := 1
  );
  return upload;
end;
$$;

CREATE OR REPLACE FUNCTION public.create_overlay_data_table_coverage_upload(
  table_id integer,
  filename text,
  content_type text
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  tbl overlay_data_tables;
  pid int;
  geostats jsonb;
  join_col text;
  enabled boolean;
begin
  select * into tbl
  from overlay_data_tables
  where id = table_id and deleted_at is null;
  if tbl is null then
    raise exception 'Data table not found or not active';
  end if;
  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = tbl.table_of_contents_item_id
    and is_draft = true
    and is_folder = false;
  if pid is null then
    raise exception 'Can only upload coverage for draft data tables';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if tbl.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; coverage files are superseded by v2 surveyed masks';
  end if;
  if tbl.subject_column is null then
    raise exception 'Choose a subject column in Display settings first';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;
  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = tbl.table_of_contents_item_id;
  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where (
      odtu.replace_overlay_data_table_id = tbl.id
      or odtu.reprocess_of_overlay_data_table_id = tbl.id
    )
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or reprocess for this data table';
  end if;

  insert into project_background_jobs (
    project_id, title, user_id, type, timeout_at
  ) values (
    pid,
    'Upload coverage file ' || tbl.name,
    nullif(current_setting('session.user_id', true), '')::integer,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;

  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id
  ) values (
    job.id,
    tbl.table_of_contents_item_id,
    filename,
    coalesce(nullif(btrim(content_type), ''), 'application/json'),
    jsonb_build_object(
      'kind', 'coverage',
      'joinColumn', tbl.join_column,
      'overlayJoinColumn', tbl.overlay_join_column,
      'name', tbl.name,
      'subjectColumn', tbl.subject_column,
      'detailColumns', to_jsonb(tbl.observation_detail_columns),
      'visualizationColumns', to_jsonb(tbl.visualization_columns)
    ),
    geostats,
    coalesce(join_col, tbl.overlay_join_column),
    tbl.id,
    tbl.id
  ) returning * into upload;
  return upload;
end;
$$;

CREATE OR REPLACE FUNCTION public.create_overlay_data_table_organism_reprocess(
  table_id integer,
  organism_config jsonb,
  class_csv_filename text DEFAULT NULL::text,
  class_csv_content_type text DEFAULT NULL::text
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  tbl overlay_data_tables;
  pid int;
  geostats jsonb;
  join_col text;
  enabled boolean;
  has_class_csv boolean;
  filename text;
  content_type text;
begin
  select *
    into tbl
  from overlay_data_tables
  where id = table_id
    and deleted_at is null;
  if tbl is null then
    raise exception 'Data table not found or not active';
  end if;

  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = tbl.table_of_contents_item_id
    and is_draft = true
    and is_folder = false;
  if pid is null then
    raise exception 'Can only enrich data tables on draft layers';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if tbl.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use uploadOverlayDataTableTaxonSource and saveOverlayDataTableV2Config instead';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;

  if organism_config is null or jsonb_typeof(organism_config) <> 'object' then
    raise exception 'organism_config must be an object';
  end if;
  if coalesce(organism_config->>'column', '') = '' then
    raise exception 'organism_config.column is required';
  end if;

  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = tbl.table_of_contents_item_id;
  if geostats is null then
    raise exception 'Overlay layer has no geostats';
  end if;

  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where (
      odtu.replace_overlay_data_table_id = tbl.id
      or odtu.reprocess_of_overlay_data_table_id = tbl.id
    )
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or reprocess for this data table';
  end if;

  has_class_csv := nullif(btrim(coalesce(class_csv_filename, '')), '') is not null;
  if has_class_csv then
    filename := class_csv_filename;
    content_type := coalesce(nullif(btrim(class_csv_content_type), ''), 'text/csv');
  else
    filename := 'organism-reprocess-' || tbl.stable_id::text || '.parquet';
    content_type := 'application/vnd.apache.parquet';
  end if;

  insert into project_background_jobs (
    project_id,
    title,
    user_id,
    type,
    timeout_at
  ) values (
    pid,
    'Enrich data table organisms ' || tbl.name,
    nullif(current_setting('session.user_id', true), '')::integer,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;

  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id,
    organism_config
  ) values (
    job.id,
    tbl.table_of_contents_item_id,
    filename,
    content_type,
    jsonb_build_object(
      'joinColumn', tbl.join_column,
      'overlayJoinColumn', tbl.overlay_join_column,
      'name', tbl.name
    ),
    geostats,
    coalesce(join_col, tbl.overlay_join_column),
    tbl.id,
    tbl.id,
    organism_config
  ) returning * into upload;

  if has_class_csv then
    return upload;
  end if;

  update project_background_jobs
  set
    state = 'running',
    progress_message = 'queued',
    started_at = now(),
    timeout_at = timezone('utc', now()) + interval '15 minutes'
  where id = job.id;

  perform graphile_worker.add_job(
    'processDataTableUpload',
    json_build_object('jobId', job.id),
    max_attempts := 1
  );

  return upload;
end;
$$;

CREATE OR REPLACE FUNCTION public.update_overlay_data_table_nodata(
  table_id integer,
  nodata_values jsonb
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_row public.overlay_data_tables;
  v_old jsonb;
  v_next jsonb;
  v_editor int;
begin
  select * into v_row from overlay_data_tables where id = table_id;
  if v_row.id is null then
    raise exception 'Overlay data table not found';
  end if;
  if not session_is_admin(v_row.project_id) then
    raise exception 'Permission denied. Must be a project admin';
  end if;
  if not overlay_data_table_linked_toc_is_draft(
    v_row.table_of_contents_item_id,
    v_row.project_id
  ) then
    raise exception 'Can only update no-data values on draft data tables';
  end if;
  if v_row.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use saveOverlayDataTableV2Config instead';
  end if;
  v_next := coalesce(nodata_values, '[]'::jsonb);
  if jsonb_typeof(v_next) <> 'array' then
    raise exception 'nodata_values must be a JSON array';
  end if;
  v_old := v_row.nodata_values;
  if v_old is not distinct from v_next then
    return v_row;
  end if;
  update overlay_data_tables
    set nodata_values = v_next
    where id = table_id
    returning * into v_row;
  v_editor := nullif(current_setting('session.user_id', true), '')::int;
  if v_editor is not null then
    perform record_changelog(
      v_row.project_id,
      v_editor,
      'overlay_data_table',
      v_row.id,
      'data_table:nodata'::change_log_field_group,
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'nodata_values', v_old
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'nodata_values', v_row.nodata_values
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'reprocessed', false
      )
    );
  end if;
  return v_row;
end;
$$;

CREATE OR REPLACE FUNCTION public.update_overlay_data_table_organism(
  p_overlay_data_table_id integer,
  p_organism jsonb
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_row public.overlay_data_tables;
  v_old jsonb;
  v_editor int;
  v_organism jsonb;
begin
  select * into v_row from overlay_data_tables where id = p_overlay_data_table_id;
  if v_row.id is null then
    raise exception 'Overlay data table not found';
  end if;
  if not session_is_admin(v_row.project_id) then
    raise exception 'Permission denied. Must be a project admin';
  end if;
  if not overlay_data_table_linked_toc_is_draft(
    v_row.table_of_contents_item_id,
    v_row.project_id
  ) then
    raise exception 'Can only update organism identity on draft data tables';
  end if;
  if v_row.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use saveOverlayDataTableV2Config or taxon source mutations instead';
  end if;
  v_organism := p_organism;
  if v_organism is not null then
    if v_row.subject_column is null then
      raise exception 'Choose a subject column in Display settings first';
    end if;
    if coalesce(v_organism->>'column', '') <> ''
       and v_organism->>'column' is distinct from v_row.subject_column then
      raise exception 'organism.column must equal subject_column';
    end if;
    v_organism := jsonb_set(v_organism, '{column}', to_jsonb(v_row.subject_column));
  end if;
  v_old := v_row.organism;
  if v_old is not distinct from v_organism then
    return v_row;
  end if;
  update overlay_data_tables
    set organism = v_organism, updated_at = now()
    where id = p_overlay_data_table_id
    returning * into v_row;
  v_editor := nullif(current_setting('session.user_id', true), '')::int;
  if v_editor is not null then
    perform record_changelog(
      v_row.project_id,
      v_editor,
      'overlay_data_table',
      v_row.id,
      'data_table:organism'::change_log_field_group,
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'organism', v_old
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'organism', v_row.organism
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'reprocessed', false
      )
    );
  end if;
  return v_row;
end;
$$;

CREATE OR REPLACE FUNCTION public.update_overlay_data_table_temporal(
  p_overlay_data_table_id integer,
  p_temporal jsonb
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_row public.overlay_data_tables;
  v_old jsonb;
  v_editor int;
begin
  select * into v_row from overlay_data_tables where id = p_overlay_data_table_id;
  if v_row.id is null then
    raise exception 'Overlay data table not found';
  end if;
  if not session_is_admin(v_row.project_id) then
    raise exception 'Permission denied. Must be a project admin';
  end if;
  if not overlay_data_table_linked_toc_is_draft(
    v_row.table_of_contents_item_id,
    v_row.project_id
  ) then
    raise exception 'Can only update temporal coverage on draft data tables';
  end if;
  if v_row.derived_product_version >= 2 then
    raise exception 'Data table uses v2 configuration; use saveOverlayDataTableV2Config instead';
  end if;
  v_old := v_row.temporal;
  if v_old is not distinct from p_temporal then
    return v_row;
  end if;
  update overlay_data_tables
    set temporal = p_temporal
    where id = p_overlay_data_table_id
    returning * into v_row;
  v_editor := nullif(current_setting('session.user_id', true), '')::int;
  if v_editor is not null then
    perform record_changelog(
      v_row.project_id,
      v_editor,
      'overlay_data_table',
      v_row.id,
      'data_table:temporal'::change_log_field_group,
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'temporal', v_old
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'temporal', v_row.temporal
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'reprocessed', false
      )
    );
  end if;
  return v_row;
end;
$$;

-- 7. New v2 configuration, compile completion, and taxon-source mutations

DROP FUNCTION IF EXISTS public.save_overlay_data_table_v2_config(
  integer, text, text, text[], text, text[], text[], text, text,
  public.overlay_data_table_within_replicate_op,
  public.overlay_data_table_zero_population_mode,
  jsonb, jsonb, jsonb, jsonb, text[], text[], jsonb, jsonb
);

CREATE OR REPLACE FUNCTION public.save_overlay_data_table_v2_config(
  table_id integer,
  name text DEFAULT NULL::text,
  description text DEFAULT NULL::text,
  visualization_columns text[] DEFAULT '{}'::text[],
  subject_column text DEFAULT NULL::text,
  observation_detail_columns text[] DEFAULT '{}'::text[],
  additional_replicate_identifiers text[] DEFAULT '{}'::text[],
  replicate_label text DEFAULT 'replicate'::text,
  replicate_label_custom text DEFAULT NULL::text,
  within_replicate_op public.overlay_data_table_within_replicate_op DEFAULT 'sum'::public.overlay_data_table_within_replicate_op,
  zero_population_mode public.overlay_data_table_zero_population_mode DEFAULT 'any_missing_subjects'::public.overlay_data_table_zero_population_mode,
  sentinel_rules jsonb DEFAULT '[]'::jsonb,
  exclusion_rules jsonb DEFAULT '[]'::jsonb,
  nodata_values jsonb DEFAULT '[]'::jsonb,
  temporal jsonb DEFAULT NULL::jsonb,
  hidden_filter_columns text[] DEFAULT '{}'::text[],
  required_filter_columns text[] DEFAULT '{}'::text[],
  filter_column_labels jsonb DEFAULT '{}'::jsonb,
  organism jsonb DEFAULT NULL::jsonb,
  column_calculations jsonb DEFAULT '{}'::jsonb
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  old_tbl overlay_data_tables;
  upload overlay_data_table_uploads;
  job project_background_jobs;
  pid int;
  enabled boolean;
  join_col text;
  geostats jsonb;
  editor_id int;
  new_name text;
  new_description text;
  new_viz_cols text[];
  new_subject text;
  new_details text[];
  new_identifiers text[];
  new_label text;
  new_label_custom text;
  new_required text[];
  new_hidden text[];
  new_labels jsonb;
  new_sentinels jsonb;
  new_exclusions jsonb;
  new_nodata jsonb;
  new_organism jsonb;
  new_within_op public.overlay_data_table_within_replicate_op;
  new_column_calculations jsonb;
  calc_rec record;
  calc_op text;
  calc_weight text;
  calc_across text;
  calc_allow_filter boolean;
  calc_entry jsonb;
  viz_col text;
  new_zero_mode public.overlay_data_table_zero_population_mode;
  needs_compile boolean;
  updated_tbl overlay_data_tables;
  pending_config jsonb;
  target_revision int;
begin
  select * into old_tbl
  from overlay_data_tables
  where id = table_id
    and deleted_at is null
  for update;
  if old_tbl is null then
    raise exception 'Active data table not found';
  end if;

  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = old_tbl.table_of_contents_item_id
    and is_draft = true
    and is_folder = false;
  if pid is null then
    raise exception 'Can only configure v2 settings on draft layers';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;

  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where (
      odtu.replace_overlay_data_table_id = old_tbl.id
      or odtu.reprocess_of_overlay_data_table_id = old_tbl.id
    )
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or compile job for this data table';
  end if;

  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = old_tbl.table_of_contents_item_id;
  if geostats is null then
    raise exception 'Overlay layer has no geostats';
  end if;

  new_name := coalesce(nullif(btrim(save_overlay_data_table_v2_config.name), ''), old_tbl.name);
  new_description := case
    when save_overlay_data_table_v2_config.description is null then null
    else nullif(btrim(save_overlay_data_table_v2_config.description), '')
  end;
  if new_description is not null and char_length(new_description) > 200 then
    raise exception 'description must be 200 characters or fewer';
  end if;

  select coalesce(array_agg(c order by ordinality), '{}')
    into new_viz_cols
  from unnest(coalesce(save_overlay_data_table_v2_config.visualization_columns, '{}')) with ordinality as t(c, ordinality)
  where c is not null and btrim(c) <> '';

  new_subject := nullif(btrim(coalesce(save_overlay_data_table_v2_config.subject_column, '')), '');

  select coalesce(array_agg(distinct c order by c), '{}')
    into new_details
  from unnest(coalesce(save_overlay_data_table_v2_config.observation_detail_columns, '{}')) as t(c)
  where c is not null and btrim(c) <> '';

  select coalesce(array_agg(distinct c order by c), '{}')
    into new_identifiers
  from unnest(coalesce(save_overlay_data_table_v2_config.additional_replicate_identifiers, '{}')) as t(c)
  where c is not null and btrim(c) <> '';

  new_label := coalesce(nullif(btrim(save_overlay_data_table_v2_config.replicate_label), ''), 'replicate');
  if new_label not in ('replicate', 'transect', 'quadrat', 'station', 'camera', 'sample', 'custom') then
    raise exception 'Invalid replicate_label: %', new_label;
  end if;
  new_label_custom := nullif(btrim(coalesce(save_overlay_data_table_v2_config.replicate_label_custom, '')), '');
  if new_label <> 'custom' then
    new_label_custom := null;
  elsif new_label_custom is not null and char_length(new_label_custom) > 40 then
    raise exception 'replicate_label_custom is too long';
  end if;

  new_sentinels := coalesce(save_overlay_data_table_v2_config.sentinel_rules, '[]'::jsonb);
  if jsonb_typeof(new_sentinels) <> 'array' then
    raise exception 'sentinel_rules must be a JSON array';
  end if;

  new_exclusions := coalesce(save_overlay_data_table_v2_config.exclusion_rules, '[]'::jsonb);
  if jsonb_typeof(new_exclusions) <> 'array' then
    raise exception 'exclusion_rules must be a JSON array';
  end if;

  new_nodata := coalesce(save_overlay_data_table_v2_config.nodata_values, '[]'::jsonb);
  if jsonb_typeof(new_nodata) <> 'array' then
    raise exception 'nodata_values must be a JSON array';
  end if;

  if save_overlay_data_table_v2_config.temporal is not null
     and jsonb_typeof(save_overlay_data_table_v2_config.temporal) <> 'object' then
    raise exception 'temporal must be a JSON object';
  end if;

  if save_overlay_data_table_v2_config.filter_column_labels is not null
     and jsonb_typeof(save_overlay_data_table_v2_config.filter_column_labels) <> 'object' then
    raise exception 'filter_column_labels must be a JSON object';
  end if;

  select coalesce(array_agg(c order by ordinality), '{}')
    into new_required
  from unnest(coalesce(save_overlay_data_table_v2_config.required_filter_columns, '{}')) with ordinality as t(c, ordinality)
  where c is not null and btrim(c) <> '';

  select coalesce(array_agg(c order by ordinality), '{}')
    into new_hidden
  from unnest(coalesce(save_overlay_data_table_v2_config.hidden_filter_columns, '{}')) with ordinality as t(c, ordinality)
  where c is not null and btrim(c) <> ''
    and not (c = any(new_required));

  select coalesce(
    (
      select jsonb_object_agg(key, trim(val))
      from jsonb_each_text(coalesce(save_overlay_data_table_v2_config.filter_column_labels, '{}'::jsonb)) as labels(key, val)
      where length(key) > 0 and length(trim(val)) > 0
    ),
    '{}'::jsonb
  ) into new_labels;

  new_organism := save_overlay_data_table_v2_config.organism;
  if new_organism is not null then
    if jsonb_typeof(new_organism) <> 'object' then
      raise exception 'organism must be a JSON object';
    end if;
    if new_subject is null then
      raise exception 'subject_column is required when organism configuration is set';
    end if;
    new_organism := jsonb_set(new_organism, '{column}', to_jsonb(new_subject));
  end if;

  new_within_op := coalesce(
    save_overlay_data_table_v2_config.within_replicate_op,
    'sum'::public.overlay_data_table_within_replicate_op
  );

  if save_overlay_data_table_v2_config.column_calculations is not null
     and jsonb_typeof(save_overlay_data_table_v2_config.column_calculations) <> 'object' then
    raise exception 'column_calculations must be a JSON object';
  end if;

  new_column_calculations := '{}'::jsonb;
  for calc_rec in
    select key, value
    from jsonb_each(coalesce(save_overlay_data_table_v2_config.column_calculations, '{}'::jsonb))
  loop
    if jsonb_typeof(calc_rec.value) <> 'object' then
      raise exception 'column_calculations entry for % must be a JSON object', calc_rec.key;
    end if;
    calc_op := lower(coalesce(calc_rec.value->>'withinReplicateOp', ''));
    if calc_op not in ('sum', 'mean') then
      raise exception 'column_calculations.%.withinReplicateOp must be sum or mean', calc_rec.key;
    end if;
    calc_weight := nullif(btrim(coalesce(calc_rec.value->>'weightColumn', '')), '');
    if calc_weight is not null then
      if calc_weight = calc_rec.key then
        raise exception 'weightColumn for % cannot reference the same column', calc_rec.key;
      end if;
      if calc_weight = old_tbl.join_column then
        raise exception 'weightColumn cannot be the join column';
      end if;
      if new_subject is not null and calc_weight = new_subject then
        raise exception 'weightColumn cannot be the subject column';
      end if;
    end if;
    calc_across := lower(nullif(btrim(coalesce(calc_rec.value->>'acrossReplicateWeighting', '')), ''));
    if calc_across is not null and calc_across not in ('equal', 'weighted') then
      raise exception 'column_calculations.%.acrossReplicateWeighting must be equal or weighted', calc_rec.key;
    end if;
    calc_allow_filter := false;
    if calc_rec.value ? 'allowAsFilter' then
      if jsonb_typeof(calc_rec.value->'allowAsFilter') not in ('boolean', 'null') then
        raise exception 'column_calculations.%.allowAsFilter must be a boolean', calc_rec.key;
      end if;
      calc_allow_filter := (calc_op = 'mean') and coalesce((calc_rec.value->>'allowAsFilter')::boolean, false);
    end if;
    if calc_rec.key = any(new_viz_cols) then
      if calc_weight is not null then
        calc_entry := jsonb_build_object(
          'withinReplicateOp', calc_op,
          'weightColumn', calc_weight,
          'acrossReplicateWeighting',
            case
              when calc_op = 'sum' then 'weighted'
              else coalesce(calc_across, 'weighted')
            end
        );
      else
        calc_entry := jsonb_build_object('withinReplicateOp', calc_op);
      end if;
      if calc_allow_filter then
        calc_entry := calc_entry || jsonb_build_object('allowAsFilter', true);
      end if;
      new_column_calculations := jsonb_set(
        new_column_calculations,
        array[calc_rec.key],
        calc_entry
      );
    end if;
  end loop;

  foreach viz_col in array new_viz_cols loop
    if not (new_column_calculations ? viz_col) then
      new_column_calculations := jsonb_set(
        new_column_calculations,
        array[viz_col],
        jsonb_build_object('withinReplicateOp', new_within_op::text)
      );
    end if;
  end loop;

  if array_length(new_viz_cols, 1) >= 1
     and (new_column_calculations ? new_viz_cols[1]) then
    new_within_op := (new_column_calculations->new_viz_cols[1]->>'withinReplicateOp')::public.overlay_data_table_within_replicate_op;
  end if;

  new_zero_mode := coalesce(
    save_overlay_data_table_v2_config.zero_population_mode,
    'any_missing_subjects'::public.overlay_data_table_zero_population_mode
  );

  editor_id := nullif(current_setting('session.user_id', true), '')::int;

  -- Fast path: if the table already has an active v2 compiled product and only
  -- display/filter metadata changed (none of the compile-affecting settings),
  -- update overlay_data_tables in place without enqueuing a DuckDB recompile.
  needs_compile := (
    old_tbl.derived_product_version is distinct from 2
    or coalesce(old_tbl.derived_product_revision, 0) <= 0
    or old_tbl.derived_product_remote is null
    or new_viz_cols is distinct from coalesce(old_tbl.visualization_columns, '{}'::text[])
    or new_subject is distinct from old_tbl.subject_column
    or new_details is distinct from coalesce(old_tbl.observation_detail_columns, '{}'::text[])
    or new_identifiers is distinct from coalesce(old_tbl.additional_replicate_identifiers, '{}'::text[])
    or new_within_op is distinct from old_tbl.within_replicate_op
    or (
      select coalesce(jsonb_object_agg(key, value - 'allowAsFilter'), '{}'::jsonb)
      from jsonb_each(coalesce(new_column_calculations, '{}'::jsonb))
    ) is distinct from (
      select coalesce(jsonb_object_agg(key, value - 'allowAsFilter'), '{}'::jsonb)
      from jsonb_each(coalesce(old_tbl.column_calculations, '{}'::jsonb))
    )
    or new_zero_mode is distinct from old_tbl.zero_population_mode
    or new_sentinels is distinct from coalesce(old_tbl.sentinel_rules, '[]'::jsonb)
    or new_exclusions is distinct from coalesce(old_tbl.exclusion_rules, '[]'::jsonb)
    or new_nodata is distinct from coalesce(old_tbl.nodata_values, '[]'::jsonb)
    or (
      case
        when save_overlay_data_table_v2_config.temporal is null then null::jsonb
        else save_overlay_data_table_v2_config.temporal - 'coverage' - 'authoredBy'
      end
    ) is distinct from (
      case
        when old_tbl.temporal is null then null::jsonb
        else old_tbl.temporal - 'coverage' - 'authoredBy'
      end
    )
    or new_organism is distinct from old_tbl.organism
  );

  if not needs_compile then
    update overlay_data_tables
    set name = new_name,
        description = new_description,
        replicate_label = new_label,
        replicate_label_custom = new_label_custom,
        column_calculations = new_column_calculations,
        hidden_filter_columns = new_hidden,
        required_filter_columns = new_required,
        filter_column_labels = new_labels,
        updated_at = now()
    where id = old_tbl.id
      and deleted_at is null
    returning * into updated_tbl;

    if editor_id is not null and (
      new_name is distinct from old_tbl.name
      or new_description is distinct from old_tbl.description
      or new_label is distinct from old_tbl.replicate_label
      or new_label_custom is distinct from old_tbl.replicate_label_custom
      or new_column_calculations is distinct from coalesce(old_tbl.column_calculations, '{}'::jsonb)
      or new_hidden is distinct from coalesce(old_tbl.hidden_filter_columns, '{}'::text[])
      or new_required is distinct from coalesce(old_tbl.required_filter_columns, '{}'::text[])
      or new_labels is distinct from coalesce(old_tbl.filter_column_labels, '{}'::jsonb)
    ) then
      perform record_changelog(
        updated_tbl.project_id,
        editor_id,
        'overlay_data_table',
        updated_tbl.id,
        'data_table:visualization_settings_updated'::change_log_field_group,
        jsonb_build_object(
          'name', old_tbl.name,
          'description', old_tbl.description,
          'version', old_tbl.version,
          'derivedProductVersion', old_tbl.derived_product_version,
          'visualizationColumns', old_tbl.visualization_columns,
          'subjectColumn', old_tbl.subject_column,
          'observationDetailColumns', old_tbl.observation_detail_columns,
          'additionalReplicateIdentifiers', old_tbl.additional_replicate_identifiers,
          'replicateLabel', old_tbl.replicate_label,
          'replicateLabelCustom', old_tbl.replicate_label_custom,
          'withinReplicateOp', old_tbl.within_replicate_op,
          'columnCalculations', old_tbl.column_calculations,
          'zeroPopulationMode', old_tbl.zero_population_mode,
          'sentinelRules', old_tbl.sentinel_rules,
          'exclusionRules', old_tbl.exclusion_rules,
          'nodataValues', old_tbl.nodata_values,
          'temporal', old_tbl.temporal,
          'hiddenFilterColumns', old_tbl.hidden_filter_columns,
          'requiredFilterColumns', old_tbl.required_filter_columns,
          'filterColumnLabels', old_tbl.filter_column_labels,
          'organism', old_tbl.organism
        ),
        jsonb_build_object(
          'name', updated_tbl.name,
          'description', updated_tbl.description,
          'version', updated_tbl.version,
          'derivedProductVersion', updated_tbl.derived_product_version,
          'visualizationColumns', updated_tbl.visualization_columns,
          'subjectColumn', updated_tbl.subject_column,
          'observationDetailColumns', updated_tbl.observation_detail_columns,
          'additionalReplicateIdentifiers', updated_tbl.additional_replicate_identifiers,
          'replicateLabel', updated_tbl.replicate_label,
          'replicateLabelCustom', updated_tbl.replicate_label_custom,
          'withinReplicateOp', updated_tbl.within_replicate_op,
          'columnCalculations', updated_tbl.column_calculations,
          'zeroPopulationMode', updated_tbl.zero_population_mode,
          'sentinelRules', updated_tbl.sentinel_rules,
          'exclusionRules', updated_tbl.exclusion_rules,
          'nodataValues', updated_tbl.nodata_values,
          'temporal', updated_tbl.temporal,
          'hiddenFilterColumns', updated_tbl.hidden_filter_columns,
          'requiredFilterColumns', updated_tbl.required_filter_columns,
          'filterColumnLabels', updated_tbl.filter_column_labels,
          'organism', updated_tbl.organism
        ),
        null, null,
        jsonb_build_object(
          'table_of_contents_item_id', updated_tbl.table_of_contents_item_id,
          'version', updated_tbl.version,
          'derivedProductRevision', updated_tbl.derived_product_revision,
          'v2Config', true
        )
      );
    end if;

    return null;
  end if;

  -- Stage the validated v2 configuration on the compile job instead of
  -- mutating overlay_data_tables before compileV2 succeeds. This guarantees
  -- the live table row always matches its active R2 artifacts while a compile
  -- is running or if it fails, while keeping the failed draft recoverable.
  pending_config := jsonb_build_object(
    'name', new_name,
    'description', new_description,
    'visualizationColumns', to_jsonb(new_viz_cols),
    'subjectColumn', new_subject,
    'observationDetailColumns', to_jsonb(new_details),
    'additionalReplicateIdentifiers', to_jsonb(new_identifiers),
    'replicateLabel', new_label,
    'replicateLabelCustom', new_label_custom,
    'withinReplicateOp', new_within_op,
    'columnCalculations', new_column_calculations,
    'zeroPopulationMode', new_zero_mode,
    'sentinelRules', new_sentinels,
    'exclusionRules', new_exclusions,
    'nodataValues', new_nodata,
    'temporal', save_overlay_data_table_v2_config.temporal,
    'hiddenFilterColumns', to_jsonb(new_hidden),
    'requiredFilterColumns', to_jsonb(new_required),
    'filterColumnLabels', new_labels,
    'organism', new_organism
  );

  target_revision := old_tbl.derived_product_revision + 1;

  insert into project_background_jobs (
    project_id,
    title,
    user_id,
    type,
    timeout_at
  ) values (
    pid,
    'Compile data table ' || new_name,
    editor_id,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;

  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id,
    temporal_config,
    nodata_config,
    organism_config
  ) values (
    job.id,
    old_tbl.table_of_contents_item_id,
    'compile-v2-' || old_tbl.stable_id::text || '-r' || target_revision::text || '.parquet',
    'application/vnd.apache.parquet',
    jsonb_build_object(
      'kind', 'compile_v2',
      'tableId', old_tbl.id,
      'stableId', old_tbl.stable_id,
      'targetRevision', target_revision,
      'joinColumn', old_tbl.join_column,
      'overlayJoinColumn', old_tbl.overlay_join_column,
      'name', new_name,
      'pendingConfig', pending_config
    ),
    geostats,
    coalesce(join_col, old_tbl.overlay_join_column),
    old_tbl.id,
    old_tbl.id,
    save_overlay_data_table_v2_config.temporal,
    jsonb_build_object('values', new_nodata),
    new_organism
  ) returning * into upload;

  update project_background_jobs
  set state = 'running',
      progress_message = 'queued',
      started_at = now(),
      timeout_at = timezone('utc', now()) + interval '15 minutes'
  where id = job.id;

  perform graphile_worker.add_job(
    'processDataTableUpload',
    json_build_object('jobId', job.id),
    max_attempts := 1
  );

  return upload;
end;
$$;

COMMENT ON FUNCTION public.save_overlay_data_table_v2_config(
  integer, text, text, text[], text, text[], text[], text, text,
  public.overlay_data_table_within_replicate_op,
  public.overlay_data_table_zero_population_mode,
  jsonb, jsonb, jsonb, jsonb, text[], text[], jsonb, jsonb,
  jsonb
) IS 'Admin-only. Validates and stages v2 data table configuration on a compileV2 background job (leaving the live row untouched until compileV2 succeeds) and enqueues compilation.';

GRANT ALL ON FUNCTION public.save_overlay_data_table_v2_config(
  integer, text, text, text[], text, text[], text[], text, text,
  public.overlay_data_table_within_replicate_op,
  public.overlay_data_table_zero_population_mode,
  jsonb, jsonb, jsonb, jsonb, text[], text[], jsonb, jsonb,
  jsonb
) TO seasketch_user;

DROP FUNCTION IF EXISTS public.complete_overlay_data_table_v2_compile(
  uuid, integer, text, integer, jsonb, jsonb
);

CREATE OR REPLACE FUNCTION public.complete_overlay_data_table_v2_compile(
  job_id uuid,
  p_derived_product_revision integer,
  p_derived_product_remote text,
  p_row_count integer DEFAULT NULL::integer,
  p_organism jsonb DEFAULT NULL::jsonb,
  p_temporal jsonb DEFAULT NULL::jsonb,
  p_taxon_product_revision integer DEFAULT NULL::integer,
  p_taxon_product_remote text DEFAULT NULL::text
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  v_old overlay_data_tables;
  v_row overlay_data_tables;
  v_cfg jsonb;
  v_temporal jsonb;
  v_organism jsonb;
  editor_id int;
begin
  select * into upload
  from overlay_data_table_uploads
  where project_background_job_id = job_id;
  if upload is null then
    raise exception 'Upload not found for job';
  end if;

  select * into job from project_background_jobs where id = job_id;
  if job.state not in ('queued', 'running') then
    raise exception 'Job is no longer active (state: %)', job.state;
  end if;

  if upload.reprocess_of_overlay_data_table_id is null then
    raise exception 'compileV2 job is missing reprocess_of_overlay_data_table_id';
  end if;
  if p_derived_product_revision is null or p_derived_product_revision <= 0 then
    raise exception 'p_derived_product_revision must be positive';
  end if;
  if nullif(btrim(p_derived_product_remote), '') is null then
    raise exception 'p_derived_product_remote is required';
  end if;

  select * into v_old
  from overlay_data_tables
  where id = upload.reprocess_of_overlay_data_table_id
    and deleted_at is null
  for update;
  if v_old is null then
    raise exception 'Source data table is no longer active';
  end if;
  if p_derived_product_revision <= v_old.derived_product_revision then
    raise exception 'p_derived_product_revision (%) must be greater than current revision (%)',
      p_derived_product_revision, v_old.derived_product_revision;
  end if;

  v_cfg := case
    when jsonb_typeof(upload.processing_options->'pendingConfig') = 'object'
      then upload.processing_options->'pendingConfig'
    else null
  end;

  if v_cfg is not null then
    v_temporal := coalesce(
      p_temporal,
      case
        when v_cfg->'temporal' is null or v_cfg->'temporal' = 'null'::jsonb then null
        else v_cfg->'temporal'
      end
    );
    v_organism := coalesce(
      p_organism,
      case
        when nullif(btrim(coalesce(v_cfg->>'subjectColumn', '')), '') is null then null
        when v_old.taxon_product_remote is not null
             and v_old.organism is not null
             and v_old.organism->>'column' = nullif(btrim(coalesce(v_cfg->>'subjectColumn', '')), '')
          then v_old.organism
        when v_cfg->'organism' is null or v_cfg->'organism' = 'null'::jsonb then null
        else v_cfg->'organism'
      end
    );

    update overlay_data_tables
    set name = coalesce(nullif(btrim(v_cfg->>'name'), ''), v_old.name),
        description = nullif(btrim(coalesce(v_cfg->>'description', '')), ''),
        visualization_columns = coalesce(
          (select array_agg(elem) from jsonb_array_elements_text(v_cfg->'visualizationColumns') as elem),
          '{}'::text[]
        ),
        subject_column = nullif(btrim(coalesce(v_cfg->>'subjectColumn', '')), ''),
        observation_detail_columns = coalesce(
          (select array_agg(elem) from jsonb_array_elements_text(v_cfg->'observationDetailColumns') as elem),
          '{}'::text[]
        ),
        additional_replicate_identifiers = coalesce(
          (select array_agg(elem) from jsonb_array_elements_text(v_cfg->'additionalReplicateIdentifiers') as elem),
          '{}'::text[]
        ),
        replicate_label = coalesce(nullif(btrim(v_cfg->>'replicateLabel'), ''), 'replicate'),
        replicate_label_custom = nullif(btrim(coalesce(v_cfg->>'replicateLabelCustom', '')), ''),
        within_replicate_op = coalesce(
          nullif(v_cfg->>'withinReplicateOp', '')::public.overlay_data_table_within_replicate_op,
          v_old.within_replicate_op
        ),
        column_calculations = case
          when v_cfg ? 'columnCalculations' and jsonb_typeof(v_cfg->'columnCalculations') = 'object'
            then v_cfg->'columnCalculations'
          else v_old.column_calculations
        end,
        zero_population_mode = coalesce(
          nullif(v_cfg->>'zeroPopulationMode', '')::public.overlay_data_table_zero_population_mode,
          v_old.zero_population_mode
        ),
        sentinel_rules = coalesce(v_cfg->'sentinelRules', '[]'::jsonb),
        exclusion_rules = coalesce(v_cfg->'exclusionRules', '[]'::jsonb),
        nodata_values = coalesce(v_cfg->'nodataValues', '[]'::jsonb),
        temporal = v_temporal,
        hidden_filter_columns = coalesce(
          (select array_agg(elem) from jsonb_array_elements_text(v_cfg->'hiddenFilterColumns') as elem),
          '{}'::text[]
        ),
        required_filter_columns = coalesce(
          (select array_agg(elem) from jsonb_array_elements_text(v_cfg->'requiredFilterColumns') as elem),
          '{}'::text[]
        ),
        filter_column_labels = coalesce(v_cfg->'filterColumnLabels', '{}'::jsonb),
        organism = v_organism,
        taxon_product_revision = coalesce(
          p_taxon_product_revision,
          taxon_product_revision
        ),
        taxon_product_remote = case
          when nullif(btrim(p_taxon_product_remote), '') is not null
            then btrim(p_taxon_product_remote)
          when nullif(btrim(coalesce(v_cfg->>'subjectColumn', '')), '') is null
            then null
          else taxon_product_remote
        end,
        derived_product_version = 2,
        derived_product_revision = p_derived_product_revision,
        derived_product_remote = btrim(p_derived_product_remote),
        row_count = coalesce(p_row_count, row_count),
        updated_at = now()
    where id = v_old.id
      and deleted_at is null
    returning * into v_row;
  else
    update overlay_data_tables
    set derived_product_version = 2,
        derived_product_revision = p_derived_product_revision,
        derived_product_remote = btrim(p_derived_product_remote),
        row_count = coalesce(p_row_count, row_count),
        organism = coalesce(p_organism, organism),
        taxon_product_revision = coalesce(
          p_taxon_product_revision,
          taxon_product_revision
        ),
        taxon_product_remote = coalesce(
          nullif(btrim(p_taxon_product_remote), ''),
          taxon_product_remote
        ),
        temporal = coalesce(p_temporal, temporal),
        updated_at = now()
    where id = v_old.id
      and deleted_at is null
    returning * into v_row;
  end if;

  if not found or v_row.id is null then
    raise exception 'Source data table is no longer active';
  end if;

  editor_id := coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::int);
  if editor_id is not null and v_cfg is not null then
    perform record_changelog(
      v_row.project_id,
      editor_id,
      'overlay_data_table',
      v_row.id,
      'data_table:visualization_settings_updated'::change_log_field_group,
      jsonb_build_object(
        'name', v_old.name,
        'description', v_old.description,
        'version', v_old.version,
        'derivedProductVersion', v_old.derived_product_version,
        'visualizationColumns', v_old.visualization_columns,
        'subjectColumn', v_old.subject_column,
        'observationDetailColumns', v_old.observation_detail_columns,
        'additionalReplicateIdentifiers', v_old.additional_replicate_identifiers,
        'replicateLabel', v_old.replicate_label,
        'replicateLabelCustom', v_old.replicate_label_custom,
        'withinReplicateOp', v_old.within_replicate_op,
        'columnCalculations', v_old.column_calculations,
        'zeroPopulationMode', v_old.zero_population_mode,
        'sentinelRules', v_old.sentinel_rules,
        'exclusionRules', v_old.exclusion_rules,
        'nodataValues', v_old.nodata_values,
        'temporal', v_old.temporal,
        'hiddenFilterColumns', v_old.hidden_filter_columns,
        'requiredFilterColumns', v_old.required_filter_columns,
        'filterColumnLabels', v_old.filter_column_labels,
        'organism', v_old.organism
      ),
      jsonb_build_object(
        'name', v_row.name,
        'description', v_row.description,
        'version', v_row.version,
        'derivedProductVersion', v_row.derived_product_version,
        'visualizationColumns', v_row.visualization_columns,
        'subjectColumn', v_row.subject_column,
        'observationDetailColumns', v_row.observation_detail_columns,
        'additionalReplicateIdentifiers', v_row.additional_replicate_identifiers,
        'replicateLabel', v_row.replicate_label,
        'replicateLabelCustom', v_row.replicate_label_custom,
        'withinReplicateOp', v_row.within_replicate_op,
        'columnCalculations', v_row.column_calculations,
        'zeroPopulationMode', v_row.zero_population_mode,
        'sentinelRules', v_row.sentinel_rules,
        'exclusionRules', v_row.exclusion_rules,
        'nodataValues', v_row.nodata_values,
        'temporal', v_row.temporal,
        'hiddenFilterColumns', v_row.hidden_filter_columns,
        'requiredFilterColumns', v_row.required_filter_columns,
        'filterColumnLabels', v_row.filter_column_labels,
        'organism', v_row.organism
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'version', v_row.version,
        'derivedProductRevision', v_row.derived_product_revision,
        'v2Config', true
      )
    );
  end if;

  update project_background_jobs
  set state = 'complete',
      progress = 1,
      progress_message = 'complete',
      error_message = null
  where id = job_id;

  return v_row;
end;
$$;

COMMENT ON FUNCTION public.complete_overlay_data_table_v2_compile(
  uuid, integer, text, integer, jsonb, jsonb, integer, text
) IS '@omit';

CREATE OR REPLACE FUNCTION public.upload_overlay_data_table_taxon_source(
  table_id integer,
  filename text,
  content_type text,
  organism_config jsonb
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  tbl overlay_data_tables;
  pid int;
  geostats jsonb;
  join_col text;
  enabled boolean;
begin
  select * into tbl
  from overlay_data_tables
  where id = table_id
    and deleted_at is null;
  if tbl is null then
    raise exception 'Data table not found or not active';
  end if;

  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = tbl.table_of_contents_item_id
    and is_draft = true
    and is_folder = false;
  if pid is null then
    raise exception 'Can only upload taxon source for draft data tables';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;
  if nullif(btrim(coalesce(filename, '')), '') is null then
    raise exception 'filename is required';
  end if;
  if organism_config is null or jsonb_typeof(organism_config) <> 'object' then
    raise exception 'organism_config must be an object';
  end if;

  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = tbl.table_of_contents_item_id;
  if geostats is null then
    raise exception 'Overlay layer has no geostats';
  end if;

  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where (
      odtu.replace_overlay_data_table_id = tbl.id
      or odtu.reprocess_of_overlay_data_table_id = tbl.id
    )
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or compile job for this data table';
  end if;

  insert into project_background_jobs (
    project_id,
    title,
    user_id,
    type,
    timeout_at
  ) values (
    pid,
    'Upload taxon source ' || tbl.name,
    nullif(current_setting('session.user_id', true), '')::integer,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;

  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id,
    organism_config
  ) values (
    job.id,
    tbl.table_of_contents_item_id,
    btrim(filename),
    coalesce(nullif(btrim(content_type), ''), 'text/csv'),
    jsonb_build_object(
      'kind', 'taxon_source',
      'tableId', tbl.id,
      'stableId', tbl.stable_id,
      'targetTaxonRevision', tbl.taxon_product_revision + 1,
      'joinColumn', tbl.join_column,
      'overlayJoinColumn', tbl.overlay_join_column,
      'name', tbl.name
    ),
    geostats,
    coalesce(join_col, tbl.overlay_join_column),
    tbl.id,
    tbl.id,
    organism_config
  ) returning * into upload;

  return upload;
end;
$$;

COMMENT ON FUNCTION public.upload_overlay_data_table_taxon_source(
  integer, text, text, jsonb
) IS 'Admin-only. Starts a v2 taxon-source CSV upload independent of observation table reprocessing. The client PUTs the CSV to the presigned URL, then calls submitOverlayDataTableUpload.';

GRANT ALL ON FUNCTION public.upload_overlay_data_table_taxon_source(
  integer, text, text, jsonb
) TO seasketch_user;

CREATE OR REPLACE FUNCTION public.complete_overlay_data_table_taxon_source(
  job_id uuid,
  p_taxon_source_remote text,
  p_organism jsonb
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  v_old overlay_data_tables;
  v_row overlay_data_tables;
  editor_id int;
begin
  select * into upload
  from overlay_data_table_uploads
  where project_background_job_id = job_id;
  if upload is null then
    raise exception 'Upload not found for job';
  end if;

  select * into job from project_background_jobs where id = job_id;
  if job.state not in ('queued', 'running') then
    raise exception 'Job is no longer active (state: %)', job.state;
  end if;

  if upload.reprocess_of_overlay_data_table_id is null then
    raise exception 'Taxon source upload is missing reprocess_of_overlay_data_table_id';
  end if;
  if nullif(btrim(p_taxon_source_remote), '') is null then
    raise exception 'p_taxon_source_remote is required';
  end if;

  select * into v_old
  from overlay_data_tables
  where id = upload.reprocess_of_overlay_data_table_id
    and deleted_at is null
  for update;
  if v_old is null then
    raise exception 'Source data table is no longer active';
  end if;

  update overlay_data_tables
  set taxon_source_remote = btrim(p_taxon_source_remote),
      organism = coalesce(p_organism, organism),
      updated_at = now()
  where id = v_old.id
    and deleted_at is null
  returning * into v_row;

  editor_id := coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::int);
  if editor_id is not null then
    perform record_changelog(
      v_row.project_id,
      editor_id,
      'overlay_data_table',
      v_row.id,
      'data_table:organism'::change_log_field_group,
      jsonb_build_object(
        'name', v_old.name,
        'version', v_old.version,
        'id', v_old.id,
        'taxon_source_remote', v_old.taxon_source_remote,
        'organism', v_old.organism
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'taxon_source_remote', v_row.taxon_source_remote,
        'organism', v_row.organism
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'taxon_source_updated', true
      )
    );
  end if;

  update project_background_jobs
  set state = 'complete',
      progress = 1,
      progress_message = 'complete',
      error_message = null
  where id = job_id;

  return v_row;
end;
$$;

COMMENT ON FUNCTION public.complete_overlay_data_table_taxon_source(
  uuid, text, jsonb
) IS '@omit';

CREATE OR REPLACE FUNCTION public.classify_overlay_data_table_taxa(
  table_id integer,
  organism_config jsonb,
  keep_existing_taxon_source boolean DEFAULT true
) RETURNS public.overlay_data_table_uploads
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  tbl overlay_data_tables;
  pid int;
  geostats jsonb;
  join_col text;
  enabled boolean;
  target_rev integer;
begin
  select * into tbl
  from overlay_data_tables
  where id = table_id
    and deleted_at is null;
  if tbl is null then
    raise exception 'Data table not found or not active';
  end if;

  select project_id, enable_data_tables, data_table_join_column
    into pid, enabled, join_col
  from table_of_contents_items
  where id = tbl.table_of_contents_item_id
    and is_draft = true
    and is_folder = false;
  if pid is null then
    raise exception 'Can only classify taxa on draft data tables';
  end if;
  if not session_is_admin(pid) then
    raise exception 'permission denied';
  end if;
  if not coalesce(enabled, false) then
    raise exception 'Data tables are not enabled for this layer';
  end if;
  if organism_config is null or jsonb_typeof(organism_config) <> 'object' then
    raise exception 'organism_config must be an object';
  end if;
  if nullif(btrim(coalesce(organism_config->>'column', '')), '') is null then
    raise exception 'organism_config.column is required';
  end if;

  select ds.geostats into geostats
  from table_of_contents_items toc
  inner join data_layers dl on dl.id = toc.data_layer_id
  inner join data_sources ds on ds.id = dl.data_source_id
  where toc.id = tbl.table_of_contents_item_id;
  if geostats is null then
    raise exception 'Overlay layer has no geostats';
  end if;

  if exists (
    select 1
    from overlay_data_table_uploads odtu
    inner join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
    where (
      odtu.replace_overlay_data_table_id = tbl.id
      or odtu.reprocess_of_overlay_data_table_id = tbl.id
    )
      and pbj.state in ('queued', 'running')
  ) then
    raise exception 'There is already an active upload or compile job for this data table';
  end if;

  target_rev := tbl.taxon_product_revision + 1;

  insert into project_background_jobs (
    project_id,
    title,
    user_id,
    type,
    timeout_at
  ) values (
    pid,
    'Classify taxa ' || tbl.name,
    nullif(current_setting('session.user_id', true), '')::integer,
    'data_table_upload',
    timezone('utc', now()) + interval '15 minutes'
  ) returning * into job;

  insert into overlay_data_table_uploads (
    project_background_job_id,
    table_of_contents_item_id,
    filename,
    content_type,
    processing_options,
    overlay_geostats,
    overlay_join_column,
    replace_overlay_data_table_id,
    reprocess_of_overlay_data_table_id,
    organism_config
  ) values (
    job.id,
    tbl.table_of_contents_item_id,
    'classify-taxa-' || tbl.stable_id::text || '-r' || target_rev::text || '.json',
    'application/json',
    jsonb_build_object(
      'kind', 'classify_taxa',
      'tableId', tbl.id,
      'stableId', tbl.stable_id,
      'targetTaxonRevision', target_rev,
      'keepExistingTaxonSource', coalesce(keep_existing_taxon_source, true),
      'joinColumn', tbl.join_column,
      'overlayJoinColumn', tbl.overlay_join_column,
      'name', tbl.name
    ),
    geostats,
    coalesce(join_col, tbl.overlay_join_column),
    tbl.id,
    tbl.id,
    organism_config
  ) returning * into upload;

  update project_background_jobs
  set state = 'running',
      progress_message = 'queued',
      started_at = now(),
      timeout_at = timezone('utc', now()) + interval '15 minutes'
  where id = job.id;

  perform graphile_worker.add_job(
    'processDataTableUpload',
    json_build_object('jobId', job.id),
    max_attempts := 1
  );

  return upload;
end;
$$;

COMMENT ON FUNCTION public.classify_overlay_data_table_taxa(
  integer, jsonb, boolean
) IS 'Admin-only. Enqueues a standalone taxonomy classification job for a draft data table without recompiling observation products.';

GRANT ALL ON FUNCTION public.classify_overlay_data_table_taxa(
  integer, jsonb, boolean
) TO seasketch_user;

CREATE OR REPLACE FUNCTION public.complete_overlay_data_table_taxon_classification(
  job_id uuid,
  p_taxon_product_revision integer,
  p_taxon_product_remote text,
  p_organism jsonb,
  p_update_taxon_source boolean DEFAULT false,
  p_taxon_source_remote text DEFAULT NULL,
  p_taxon_source_csv_remote text DEFAULT NULL,
  p_taxon_source_filename text DEFAULT NULL
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  upload overlay_data_table_uploads;
  job project_background_jobs;
  v_old overlay_data_tables;
  v_row overlay_data_tables;
  editor_id int;
begin
  select * into upload
  from overlay_data_table_uploads
  where project_background_job_id = job_id;
  if upload is null then
    raise exception 'Upload not found for job';
  end if;

  select * into job from project_background_jobs where id = job_id;
  if job.state not in ('queued', 'running') then
    raise exception 'Job is no longer active (state: %)', job.state;
  end if;

  if upload.reprocess_of_overlay_data_table_id is null then
    raise exception 'Taxon classification job is missing reprocess_of_overlay_data_table_id';
  end if;
  if p_taxon_product_revision is null or p_taxon_product_revision < 1 then
    raise exception 'p_taxon_product_revision must be >= 1';
  end if;
  if nullif(btrim(p_taxon_product_remote), '') is null then
    raise exception 'p_taxon_product_remote is required';
  end if;

  select * into v_old
  from overlay_data_tables
  where id = upload.reprocess_of_overlay_data_table_id
    and deleted_at is null
  for update;
  if v_old is null then
    raise exception 'Source data table is no longer active';
  end if;

  update overlay_data_tables
  set taxon_product_revision = greatest(taxon_product_revision, p_taxon_product_revision),
      taxon_product_remote = btrim(p_taxon_product_remote),
      organism = p_organism,
      taxon_source_remote = case
        when p_update_taxon_source then nullif(btrim(coalesce(p_taxon_source_remote, '')), '')
        else taxon_source_remote
      end,
      taxon_source_csv_remote = case
        when p_update_taxon_source then nullif(btrim(coalesce(p_taxon_source_csv_remote, '')), '')
        else taxon_source_csv_remote
      end,
      taxon_source_filename = case
        when p_update_taxon_source then nullif(btrim(coalesce(p_taxon_source_filename, '')), '')
        else taxon_source_filename
      end,
      updated_at = now()
  where id = v_old.id
    and deleted_at is null
  returning * into v_row;

  editor_id := coalesce(job.user_id, nullif(current_setting('session.user_id', true), '')::int);
  if editor_id is not null then
    perform record_changelog(
      v_row.project_id,
      editor_id,
      'overlay_data_table',
      v_row.id,
      'data_table:organism'::change_log_field_group,
      jsonb_build_object(
        'name', v_old.name,
        'version', v_old.version,
        'id', v_old.id,
        'taxon_source_remote', v_old.taxon_source_remote,
        'taxon_source_filename', v_old.taxon_source_filename,
        'taxon_product_remote', v_old.taxon_product_remote,
        'organism', v_old.organism
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'taxon_source_remote', v_row.taxon_source_remote,
        'taxon_source_filename', v_row.taxon_source_filename,
        'taxon_product_remote', v_row.taxon_product_remote,
        'organism', v_row.organism
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'taxon_classified', true
      )
    );
  end if;

  update project_background_jobs
  set state = 'complete',
      progress = 1,
      progress_message = 'complete',
      error_message = null
  where id = job_id;

  return v_row;
end;
$$;

COMMENT ON FUNCTION public.complete_overlay_data_table_taxon_classification(
  uuid, integer, text, jsonb, boolean, text, text, text
) IS '@omit';

CREATE OR REPLACE FUNCTION public.clear_overlay_data_table_taxon_source(
  table_id integer
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_old overlay_data_tables;
  v_row overlay_data_tables;
  editor_id int;
begin
  select * into v_old
  from overlay_data_tables
  where id = table_id
    and deleted_at is null
  for update;
  if v_old is null then
    raise exception 'Active data table not found';
  end if;
  if not session_is_admin(v_old.project_id) then
    raise exception 'permission denied';
  end if;
  if not overlay_data_table_linked_toc_is_draft(
    v_old.table_of_contents_item_id,
    v_old.project_id
  ) then
    raise exception 'Can only clear taxon source on draft data tables';
  end if;

  update overlay_data_tables
  set taxon_source_remote = null,
      taxon_source_csv_remote = null,
      taxon_source_filename = null,
      taxon_product_remote = null,
      organism = null,
      updated_at = now()
  where id = v_old.id
  returning * into v_row;

  editor_id := nullif(current_setting('session.user_id', true), '')::int;
  if editor_id is not null and (
    v_old.taxon_source_remote is not null
    or v_old.taxon_product_remote is not null
    or v_old.organism is not null
  ) then
    perform record_changelog(
      v_row.project_id,
      editor_id,
      'overlay_data_table',
      v_row.id,
      'data_table:organism'::change_log_field_group,
      jsonb_build_object(
        'name', v_old.name,
        'version', v_old.version,
        'id', v_old.id,
        'taxon_source_remote', v_old.taxon_source_remote,
        'taxon_source_filename', v_old.taxon_source_filename,
        'taxon_product_remote', v_old.taxon_product_remote,
        'organism', v_old.organism
      ),
      jsonb_build_object(
        'name', v_row.name,
        'version', v_row.version,
        'id', v_row.id,
        'taxon_source_remote', null,
        'taxon_source_filename', null,
        'taxon_product_remote', null,
        'organism', null
      ),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', v_row.table_of_contents_item_id,
        'taxon_source_cleared', true
      )
    );
  end if;

  return v_row;
end;
$$;

COMMENT ON FUNCTION public.clear_overlay_data_table_taxon_source(integer) IS
  'Admin-only. Clears the attached v2 taxon source CSV remote and organism mapping on a draft data table independently of observation reprocessing.';

GRANT ALL ON FUNCTION public.clear_overlay_data_table_taxon_source(integer) TO seasketch_user;

-- Fix FK ordering in rollback_overlay_data_table_version so replaced_by_id is
-- cleared before deleting the successor row (which avoids violating
-- overlay_data_tables_replaced_by_id_fkey while still respecting
-- overlay_data_tables_active_stable_id_per_toc).
CREATE OR REPLACE FUNCTION public.rollback_overlay_data_table_version(
  table_id integer
) RETURNS public.overlay_data_tables
  LANGUAGE plpgsql SECURITY DEFINER
AS $$
declare
  target overlay_data_tables;
  successor overlay_data_tables;
  editor_id int;
begin
  select * into target from overlay_data_tables where id = table_id;
  if target is null then
    raise exception 'Data table not found';
  end if;
  if target.deleted_at is null then
    select * into target
    from overlay_data_tables
    where replaced_by_id = table_id
      and deleted_at is not null
    order by version desc
    limit 1;
    if target is null then
      raise exception 'No previous version found to rollback to';
    end if;
  end if;
  if not session_is_admin(target.project_id) then
    raise exception 'permission denied';
  end if;
  if not exists (
    select 1 from table_of_contents_items
    where id = target.table_of_contents_item_id and is_draft = true
  ) then
    raise exception 'Can only rollback data tables on draft layers';
  end if;

  select * into successor
  from overlay_data_tables
  where id = target.replaced_by_id
    and deleted_at is null
  limit 1;
  if successor is null then
    raise exception 'No successor version found to rollback from';
  end if;

  update overlay_data_tables
  set replaced_by_id = null
  where id = target.id;

  delete from overlay_data_tables where id = successor.id;

  update overlay_data_tables
  set deleted_at = null, updated_at = now()
  where id = target.id
  returning * into target;

  editor_id := nullif(current_setting('session.user_id', true), '')::int;
  if editor_id is not null then
    perform record_changelog(
      target.project_id,
      editor_id,
      'overlay_data_table',
      target.id,
      'data_table:rollback'::change_log_field_group,
      jsonb_build_object('removed_version', successor.version),
      jsonb_build_object('name', target.name, 'version', target.version),
      null, null,
      jsonb_build_object(
        'table_of_contents_item_id', target.table_of_contents_item_id,
        'removed_id', successor.id
      )
    );
  end if;
  return target;
end;
$$;
