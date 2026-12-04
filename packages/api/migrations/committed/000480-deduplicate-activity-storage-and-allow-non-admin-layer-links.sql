--! Previous: sha1:ecbb4b96f6025b28723773fcd2d664197dc4ee9d
--! Hash: sha1:9c6f92030a74979099b40bf2d5a14bc891be6923
--! Message: deduplicate activity storage and allow non-admin layer links

-- Align project Activity "Layers Stored" storage accounting with
-- Data Hosting Quota (draft TOC sources + archived sources, avoiding
-- double-counting published copies of data_upload_outputs), and allow
-- signed-in non-admin project members with layer access to create or
-- fetch published layer links.

CREATE OR REPLACE FUNCTION public._project_uploads_storage_used(pid integer) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select coalesce(sum(size), 0)::bigint
  from data_upload_outputs
  where data_source_id = any (
    select dl.data_source_id
    from data_layers dl
    inner join data_sources ds on ds.id = dl.data_source_id
    where dl.id = any (
      select data_layer_id
      from table_of_contents_items
      where project_id = pid
        and data_layer_id is not null
        and is_draft = true
    )
    and ds.project_id = pid
    union
    select ads.data_source_id
    from archived_data_sources ads
    inner join data_sources ds on ds.id = ads.data_source_id
    where ds.project_id = pid
  );
$$;

COMMENT ON FUNCTION public._project_uploads_storage_used(pid integer) IS '@omit';
REVOKE ALL ON FUNCTION public._project_uploads_storage_used(pid integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.projects_data_hosting_quota_used(p public.projects) RETURNS bigint
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
    declare
      sum_bytes bigint;
      quota bigint;
    begin
    if session_is_admin(p.id) != true then
      raise 'Permission denied';
    end if;
    sum_bytes := public._project_uploads_storage_used(p.id);
    select projects_data_hosting_quota(p) into quota;
    if sum_bytes < quota then
      return sum_bytes;
    end if;
    if sum_bytes is null then
      return 0;
    end if;
    return quota;
    end;
  $$;

CREATE OR REPLACE FUNCTION public.projects_activity(p public.projects, period public.activity_stats_period) RETURNS public.project_activity_stats
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
    declare
      stats project_activity_stats;
    begin
      select 
        (select coalesce(count(*), 0) from project_participants where project_id = p.id)::integer,
        public._project_uploads_storage_used(p.id),
        (
          select coalesce(sum(forums_post_count(forums.*)), 0) from forums where project_id = p.id
        ),
        (
          select coalesce(count(*), 0) from sketches where sketch_class_id in (
            select id from sketch_classes where project_id = p.id
          )
        ),
        (
          select coalesce(sum(surveys_submitted_response_count(surveys.*)),0) from surveys where project_id = p.id
        ),
        (
          select coalesce(count(*), 0) from data_sources where project_id = p.id and type in ('seasketch-vector', 'seasketch-raster', 'seasketch-mvt')
        ),
        (select coalesce(count(*), 0) from data_sources where project_id = p.id)::integer,

        coalesce(sum(new_users), 0)::integer, 
        coalesce(sum(new_sketches), 0)::integer, 
        coalesce(sum(new_data_sources), 0)::integer, 
        coalesce(sum(new_forum_posts), 0)::integer, 
        coalesce(sum(new_survey_responses), 0)::integer, 
        coalesce(sum(new_uploaded_layers), 0)::integer, 
        coalesce(sum(new_uploaded_bytes), 0)::bigint
      into stats
      from 
        project_activity
      where project_activity.project_id = p.id and 
      date >= now() - (
        case period
          when '24hrs' then '24 hours'::interval
          when '7-days' then '7 days'::interval
          when '30-days' then '30 days'::interval
          when '6-months' then '6 months'::interval
          when '1-year' then '1 year'::interval
          else '1 day'::interval
        end
      ) and
      (session_is_admin(p.id) or p.access_control = 'public');
      return stats;
    end;
  $$;

CREATE OR REPLACE FUNCTION public.record_project_activity(pid integer) RETURNS public.project_activity
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
    insert into project_activity (
      project_id,
      date,
      registered_users,
      uploads_storage_used,
      forum_posts,
      sketches,
      survey_responses,
      uploaded_layers,
      data_sources,
      new_users,
      new_sketches,
      new_data_sources,
      new_forum_posts,
      new_survey_responses,
      new_uploaded_layers,
      new_uploaded_bytes
    )
    select
      pid,
      current_date,
      (select count(*)::int from project_participants where project_id = pid),
      public._project_uploads_storage_used(pid),
      (select count(*)::int from posts where topic_id = any (
        select id from topics where forum_id = any (
          select id from forums where project_id = pid
        )
      )),
      (select count(*)::int from sketches where response_id is null and sketch_class_id = any (
        select id from sketch_classes where project_id = pid
      )),
      (select count(*)::int from survey_responses where survey_id = any (
        select id from surveys where project_id = pid
      )),
      (select count(*)::int from data_sources where project_id = pid and type in (
      'seasketch-vector', 'seasketch-raster', 'seasketch-mvt'
      )),
      (select count(*)::int from data_sources where project_id = pid),
      (select count(*)::int from project_participants where project_id = pid and requested_at >= current_date),
      (
        select count(*)::int from sketches where created_at >= current_date and response_id is null and sketch_class_id = any (
          select id from sketch_classes where project_id = pid
        )
      ),
      (select count(*)::int from data_sources where project_id = pid and created_at >= current_date),
      (select count(*)::int from posts where created_at >= current_date and topic_id = any (
        select id from topics where forum_id = any (
          select id from forums where project_id = pid
        )
      )),
      (select count(*)::int from survey_responses where created_at >= current_date and survey_id = any (
        select id from surveys where project_id = pid
      )),
      (select count(*)::int from data_sources where project_id = pid and created_at >= current_date and type in (
      'seasketch-vector', 'seasketch-raster', 'seasketch-mvt'
      )),
      (select coalesce(sum(size)::bigint, 0) from data_upload_outputs where project_id = pid and created_at >= current_date)
      on conflict(project_id, date) do update
      set
        registered_users = excluded.registered_users,
        uploads_storage_used = excluded.uploads_storage_used,
        forum_posts = excluded.forum_posts,
        sketches = excluded.sketches,
        survey_responses = excluded.survey_responses,
        uploaded_layers = excluded.uploaded_layers,
        data_sources = excluded.data_sources,
        new_users = excluded.new_users,
        new_sketches = excluded.new_sketches,
        new_data_sources = excluded.new_data_sources,
        new_forum_posts = excluded.new_forum_posts,
        new_survey_responses = excluded.new_survey_responses,
        new_uploaded_layers = excluded.new_uploaded_layers,
        new_uploaded_bytes = excluded.new_uploaded_bytes
    returning *;
  $$;

CREATE OR REPLACE FUNCTION public.ensure_layer_link(slug text, "stableId" text, style jsonb, "selectedBasemap" integer, "basemapOptionalLayerStates" jsonb, "cameraOptions" jsonb, "mapDimensions" integer[], "basemapName" text, "layerNames" jsonb, draft boolean DEFAULT false, refresh boolean DEFAULT true) RETURNS public.map_bookmarks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  bookmark public.map_bookmarks;
  pid int;
  item_id int;
  style_changed boolean;
  uid int;
  caller_is_admin boolean;
  v_draft boolean;
  v_style jsonb;
begin
  select id into pid from projects where projects.slug = ensure_layer_link.slug;
  uid := nullif(current_setting('session.user_id', true), '')::int;
  if pid is null or uid is null then
    raise exception 'Permission denied';
  end if;

  caller_is_admin := session_is_admin(pid) is true;
  v_draft := coalesce(ensure_layer_link.draft, false);

  if v_draft then
    if not caller_is_admin then
      raise exception 'Permission denied';
    end if;
  else
    if not caller_is_admin and session_has_project_access(pid) is not true then
      raise exception 'Permission denied';
    end if;
  end if;

  select id into item_id
  from table_of_contents_items
  where project_id = pid
    and stable_id = "stableId"
    and is_draft = v_draft
    and is_folder = false;

  if item_id is null then
    if caller_is_admin and not v_draft and exists (
      select 1
      from table_of_contents_items
      where project_id = pid
        and stable_id = "stableId"
        and is_draft = true
        and is_folder = false
    ) then
      raise exception 'Publish this layer before creating a link to it';
    end if;
    raise exception 'Layer not found';
  end if;

  if not caller_is_admin and public._session_has_toc_access(item_id) is not true then
    raise exception 'Permission denied';
  end if;

  v_style := case
    when caller_is_admin then ensure_layer_link.style
    else strip_map_view_style(ensure_layer_link.style)
  end;

  select * into bookmark
  from map_bookmarks
  where project_id = pid
    and subject_stable_id = "stableId"
    and kind = 'layer_link'
    and subject_is_draft = v_draft
  for update;

  if bookmark.id is null then
    begin
      insert into map_bookmarks (
        project_id,
        user_id,
        is_public,
        style,
        visible_data_layers,
        selected_basemap,
        basemap_optional_layer_states,
        camera_options,
        map_dimensions,
        visible_sketches,
        sidebar_state,
        basemap_name,
        layer_names,
        sketch_names,
        data_table_states,
        kind,
        subject_stable_id,
        subject_is_draft
      ) values (
        pid,
        uid,
        not v_draft,
        v_style,
        array["stableId"],
        "selectedBasemap",
        coalesce("basemapOptionalLayerStates", '{}'::jsonb),
        "cameraOptions",
        "mapDimensions",
        '{}'::int[],
        '{"open": false, "width": 0, "isSmall": false}'::jsonb,
        "basemapName",
        "layerNames",
        '{}'::jsonb,
        '{}'::jsonb,
        'layer_link',
        "stableId",
        v_draft
      ) returning * into bookmark;
      return bookmark;
    exception
      when unique_violation then
        select * into bookmark
        from map_bookmarks
        where project_id = pid
          and subject_stable_id = "stableId"
          and kind = 'layer_link'
          and subject_is_draft = v_draft
        for update;
    end;
  end if;

  if bookmark.id is not null and (ensure_layer_link.refresh is not true or not caller_is_admin) then
    return bookmark;
  end if;

  style_changed :=
    bookmark.style is distinct from v_style
    or bookmark.selected_basemap is distinct from "selectedBasemap"
    or bookmark.camera_options is distinct from "cameraOptions"
    or coalesce(bookmark.basemap_optional_layer_states, '{}'::jsonb)
      is distinct from coalesce("basemapOptionalLayerStates", '{}'::jsonb)
    or bookmark.map_dimensions is distinct from "mapDimensions";

  if not style_changed
     and bookmark.layer_names is not distinct from "layerNames"
     and bookmark.basemap_name is not distinct from "basemapName" then
    return bookmark;
  end if;

  update map_bookmarks set
    style = v_style,
    selected_basemap = "selectedBasemap",
    basemap_optional_layer_states = coalesce("basemapOptionalLayerStates", '{}'::jsonb),
    camera_options = "cameraOptions",
    map_dimensions = "mapDimensions",
    basemap_name = "basemapName",
    layer_names = "layerNames",
    visible_data_layers = array["stableId"],
    visible_sketches = '{}'::int[],
    sidebar_state = '{"open": false, "width": 0, "isSmall": false}'::jsonb,
    is_public = not v_draft,
    subject_is_draft = v_draft,
    user_id = case when style_changed then uid else user_id end,
    image_id = case when style_changed then null else image_id end,
    screenshot_job_status = case
      when style_changed then 'queued'::public.worker_job_status
      else screenshot_job_status
    end,
    client_generated_thumbnail = case
      when style_changed then null
      else client_generated_thumbnail
    end
  where id = bookmark.id
  returning * into bookmark;

  if style_changed then
    perform graphile_worker.add_job(
      'createBookmarkScreenshot',
      json_build_object('id', bookmark.id),
      job_key := 'createBookmarkScreenshot:' || bookmark.id,
      max_attempts := 6
    );
  end if;

  return bookmark;
end;
$$;

COMMENT ON FUNCTION public.ensure_layer_link(slug text, "stableId" text, style jsonb, "selectedBasemap" integer, "basemapOptionalLayerStates" jsonb, "cameraOptions" jsonb, "mapDimensions" integer[], "basemapName" text, "layerNames" jsonb, draft boolean, refresh boolean) IS 'Create or fetch the shareable bookmark for one layer. Signed-in users with access to the layer can create or reuse published links; draft links and refreshing existing links are admins only. The bookmark id is stable for that layer and audience.';
