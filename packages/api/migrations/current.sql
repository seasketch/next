-- Allow optional unit label ("none") for simple ("Each row is already a summary")
-- calculation mode so admins can optionally label summary rows (e.g. "per survey mile")
-- without adding a unit suffix to tables that leave it unset.

do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'overlay_data_tables_replicate_label_check'
      and conrelid = 'public.overlay_data_tables'::regclass
      and pg_get_constraintdef(oid) not like '%''none''%'
  ) then
    alter table overlay_data_tables
      drop constraint overlay_data_tables_replicate_label_check;
    alter table overlay_data_tables
      add constraint overlay_data_tables_replicate_label_check
      check (
        replicate_label in (
          'none',
          'replicate',
          'transect',
          'quadrat',
          'station',
          'camera',
          'sample',
          'custom'
        )
      );
    alter table overlay_data_tables
      alter column replicate_label set default 'none';
    update overlay_data_tables
    set replicate_label = 'none',
        replicate_label_custom = null
    where calculation_mode = 'simple';
  end if;
end $$;

create or replace function public.complete_overlay_data_table_upload(
  job_id uuid,
  p_name text,
  p_join_column text,
  p_overlay_join_column text,
  p_row_count integer,
  p_parquet_remote text,
  p_column_stats_remote text,
  p_temporal jsonb default null::jsonb,
  p_nodata_values jsonb default null::jsonb,
  p_source_parquet_remote text default null::text
) returns public.overlay_data_tables
language plpgsql
security definer
as $_$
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
    description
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
    coalesce(old_row.replicate_label, 'none'),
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
    old_row.description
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
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote)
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
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote)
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
            'parquet_url', overlay_data_table_parquet_public_url(old_row.parquet_remote)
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

create or replace function public.set_overlay_data_table_visualization_settings(
  table_id integer,
  visualization_columns text[],
  visualization_ops text[],
  required_filter_columns text[] default '{}'::text[],
  hidden_filter_columns text[] default '{}'::text[],
  filter_column_labels jsonb default '{}'::jsonb,
  calculation_mode text default 'simple'::text,
  additional_replicate_identifiers text[] default '{}'::text[],
  replicate_label text default null::text,
  replicate_label_custom text default null::text,
  within_replicate_operations jsonb default '{}'::jsonb,
  across_replicate_operations jsonb default '{}'::jsonb,
  subject_column text default null::text,
  observation_detail_columns text[] default '{}'::text[],
  coverage_mode text default 'all_surveyed'::text,
  effort_marker_values text[] default '{}'::text[],
  excluded_values jsonb default '{}'::jsonb
) returns public.overlay_data_tables
language plpgsql
security definer
as $$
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

  new_label := coalesce(
    set_overlay_data_table_visualization_settings.replicate_label,
    case when new_mode = 'replicates' then 'replicate' else 'none' end
  );
  if new_label not in ('none', 'replicate', 'transect', 'quadrat', 'station', 'camera', 'sample', 'custom') then
    raise exception 'Invalid replicate_label: %', new_label;
  end if;
  if new_mode = 'replicates' and new_label = 'none' then
    new_label := 'replicate';
  end if;
  new_label_custom := nullif(btrim(coalesce(set_overlay_data_table_visualization_settings.replicate_label_custom, '')), '');
  if new_label <> 'custom' then
    new_label_custom := null;
  elsif new_label_custom is not null and char_length(new_label_custom) > 40 then
    raise exception 'replicate_label_custom is too long';
  elsif new_mode = 'simple' and new_label_custom is null then
    new_label := 'none';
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

  -- The subject column is locked while something saved with this call
  -- still refers to it. Clearing those references in the same save is fine.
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
