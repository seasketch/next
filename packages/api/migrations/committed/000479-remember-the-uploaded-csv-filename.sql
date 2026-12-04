--! Previous: sha1:76e703a6b10314f22c00b28f9e7ae88a04a93f1f
--! Hash: sha1:ecbb4b96f6025b28723773fcd2d664197dc4ee9d
--! Message: Remember the uploaded CSV filename

-- Remember the uploaded CSV filename and copy it with the table.

alter table public.overlay_data_tables
  add column if not exists source_csv_filename text;

comment on column public.overlay_data_tables.source_csv_filename is
  'Basename of the uploaded CSV. The original file is stored beside data.parquet under this name. Null when that file was not kept. @omit create,update';

drop function if exists public.complete_overlay_data_table_upload(uuid, text, text, text, integer, text, text, jsonb, jsonb, text);
drop function if exists public.complete_overlay_data_table_upload(uuid, text, text, text, integer, text, text, jsonb, jsonb, text, text);

CREATE OR REPLACE FUNCTION public.complete_overlay_data_table_upload(job_id uuid, p_name text, p_join_column text, p_overlay_join_column text, p_row_count integer, p_parquet_remote text, p_column_stats_remote text, p_temporal jsonb DEFAULT NULL::jsonb, p_nodata_values jsonb DEFAULT NULL::jsonb, p_source_parquet_remote text DEFAULT NULL::text, p_source_csv_filename text DEFAULT NULL::text) RETURNS public.overlay_data_tables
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
    source_csv_filename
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
    end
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


comment on function public.complete_overlay_data_table_upload(uuid, text, text, text, integer, text, text, jsonb, jsonb, text, text) is '@omit';
revoke all on function public.complete_overlay_data_table_upload(uuid, text, text, text, integer, text, text, jsonb, jsonb, text, text) from public;

CREATE OR REPLACE FUNCTION public._publish_copy_draft_toc_item(p_draft_id integer, p_sort_index integer, p_z_index integer, p_path public.ltree) RETURNS TABLE(new_toc_id integer, new_layer_id integer, draft_source_id integer)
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
    source_csv_filename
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
    odt.source_csv_filename
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = item.id
    and odt.deleted_at is null;

  return next;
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
        'source_csv_filename', odt.source_csv_filename
      )
      order by odt.stable_id
    ),
    '[]'::jsonb
  )
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = p_toc_id
    and odt.deleted_at is null;
$$;

CREATE OR REPLACE FUNCTION public.copy_table_of_contents_item_recursive(item_id integer, copy_data_source boolean, append_copy_to_name boolean, project_id integer, lpath public.ltree, parent_stable_id text) RETURNS integer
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
    source_csv_filename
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
    odt.source_csv_filename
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
