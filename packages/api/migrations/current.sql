-- Enter migration here

do $$
begin
  if to_regtype('public.spatial_type') is null then
    create type public.spatial_type as enum (
      'point',
      'line',
      'polygon',
      'raster'
    );
  end if;
end
$$;

alter table public.data_layers
  add column if not exists spatial_type public.spatial_type;

alter table public.archived_data_sources
  add column if not exists spatial_type public.spatial_type;

do $$
begin
  if not exists (
    select 1
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_type t on t.typrelid = c.oid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public'
      and t.typname = 'arcgis_import_item'
      and a.attname = 'spatial_type'
      and not a.attisdropped
  ) then
    alter type public.arcgis_import_item add attribute spatial_type public.spatial_type;
  end if;
end
$$;

create or replace function public.import_arcgis_services(
  "projectId" integer,
  items public.arcgis_import_item[],
  sources public.arcgis_import_source[]
) returns setof public.table_of_contents_items
  language plpgsql security definer
  as $$
    declare
      folder_id int;
      source arcgis_import_source;
      source_id int;
      layer_id int;
      item_id int;
      source_id_map jsonb;
      layer_id_map jsonb;
      item_id_map jsonb;
      interactive_layers int[];
      item_spatial_type spatial_type;
    begin
      source_id_map = '{}'::jsonb;
      layer_id_map = '{}'::jsonb;
      item_id_map = '{}'::jsonb;
      if session_is_admin("projectId") then
        for i in array_lower(sources, 1)..array_upper(sources, 1) loop
          source = sources[i];
          if source.type = 'arcgis-vector' then
            item_spatial_type := null;
            if array_lower(items, 1) is not null then
              for j in array_lower(items, 1)..array_upper(items, 1) loop
                if not coalesce(items[j].is_folder, false)
                  and (
                    items[j].source_id = source.id
                    or (array_length(sources, 1) = 1 and array_length(items, 1) = 1)
                  )
                then
                  item_spatial_type := items[j].spatial_type;
                  exit;
                end if;
              end loop;
            end if;

            insert into data_sources (
              project_id,
              type,
              url,
              arcgis_fetch_strategy,
              created_by
            ) values (
              "projectId",
              'arcgis-vector',
              source.url,
              source.fetch_strategy,
              current_user_id()
            ) returning id into source_id;
            select
              id_lookup_set_key(source_id_map, source.id, source_id)
            into source_id_map;

            insert into data_layers (
              project_id,
              data_source_id,
              spatial_type
            ) values (
              "projectId",
              source_id,
              item_spatial_type
            ) returning id into layer_id;
            select
              id_lookup_set_key(layer_id_map, source.id, layer_id)
            into layer_id_map;
            interactive_layers = array_append(interactive_layers, layer_id);
          elsif source.type = 'arcgis-raster-tiles' then
            item_spatial_type := null;
            if array_lower(items, 1) is not null then
              for j in array_lower(items, 1)..array_upper(items, 1) loop
                if not coalesce(items[j].is_folder, false)
                  and (
                    items[j].source_id = source.id
                    or (array_length(sources, 1) = 1 and array_length(items, 1) = 1)
                  )
                then
                  item_spatial_type := items[j].spatial_type;
                  exit;
                end if;
              end loop;
            end if;

            insert into data_sources (
              project_id,
              type,
              url,
              use_device_pixel_ratio,
              created_by
            ) values (
              "projectId",
              'arcgis-raster-tiles',
              source.url,
              true,
              current_user_id()
            ) returning id into source_id;
            insert into data_layers (
              project_id,
              data_source_id,
              spatial_type
            ) values (
              "projectId",
              source_id,
              coalesce(item_spatial_type, 'raster'::spatial_type)
            ) returning id into layer_id;
          elsif source.type = 'arcgis-dynamic-mapserver' then
            insert into data_sources (
              project_id,
              type,
              url,
              use_device_pixel_ratio,
              created_by
            ) values (
              "projectId",
              'arcgis-dynamic-mapserver',
              source.url,
              true,
              current_user_id()
            ) returning id into source_id;
            -- create data layers for each sublayer
            if array_lower(items, 1) is not null then
              for j in array_lower(items, 1)..array_upper(items, 1) loop
                if items[j].sublayer_id is not null then
                  insert into data_layers (
                    project_id,
                    data_source_id,
                    sublayer,
                    sublayer_type,
                    spatial_type
                  ) values (
                    "projectId",
                    source_id,
                    items[j].sublayer_id,
                    items[j].sublayer_type,
                    items[j].spatial_type
                  ) returning id into layer_id;
                  interactive_layers = array_append(interactive_layers, layer_id);
                  select
                    id_lookup_set_key(layer_id_map, items[j].id, layer_id)
                  into layer_id_map;
                end if;
              end loop;
            end if;
          else
            raise exception 'Source type % not supported', source.type;
          end if;
        end loop;
        if array_length(items, 1) > 1 then
          perform import_subtree("projectId", items, layer_id_map, null);
        else
          insert into table_of_contents_items (
            project_id,
            is_draft,
            is_folder,
            data_layer_id,
            title,
            stable_id,
            path
          ) values (
            "projectId",
            true,
            false,
            layer_id,
            items[1].title,
            items[1].stable_id,
            items[1].stable_id::ltree
          );
        end if;
        update interactivity_settings
        set type = 'ALL_PROPERTIES_POPUP'
        where id = any(
          (
            select
              interactivity_settings_id
            from
              data_layers
            where
              id = any(interactive_layers)
          )
        );
      else
        raise exception 'Only admins can import ArcGIS services';
      end if;
    end;
  $$;

create or replace function public._publish_copy_draft_toc_item(
  p_draft_id integer,
  p_sort_index integer,
  p_z_index integer,
  p_path public.ltree
) returns table(new_toc_id integer, new_layer_id integer, draft_source_id integer)
  language plpgsql security definer
  set search_path to 'public', 'pg_temp'
  as $$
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
    description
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
    odt.description
  from overlay_data_tables odt
  where odt.table_of_contents_item_id = item.id
    and odt.deleted_at is null;

  return next;
end;
$$;

create or replace function public.copy_table_of_contents_item(
  item_id integer,
  copy_data_source boolean,
  append_copy_to_name boolean,
  "projectId" integer,
  lpath public.ltree,
  "parentStableId" text
) returns integer
  language plpgsql security definer
  as $$
    declare
      copy_id int;
      child record;
      data_layer_copy_id int;
      original_data_source_id int;
      original_data_layer_id int;
      ds_id int;
      interactivity_id int;
      new_stable_id text;
      new_lpath ltree;
      isfolder boolean;
    begin
      select
        data_layer_id,
        is_folder
      into
        original_data_layer_id,
        isfolder
      from
        table_of_contents_items
      where
        id = item_id;
      if isfolder = false and original_data_layer_id is null then
        raise exception 'original_data_layer_id is null';
      end if;
      select
        data_source_id
      into
        original_data_source_id
      from
        data_layers
      where
        id = original_data_layer_id;
      if isfolder = false and original_data_source_id is null then
        raise exception 'original_data_source_id is null. original_data_layer=%', original_data_layer_id;
      end if;
      -- copy data source, if necessary
      if isfolder = false and copy_data_source then
        insert into data_sources (
          project_id,
          type,
          attribution,
          bounds,
          maxzoom,
          minzoom,
          url,
          scheme,
          tiles,
          tile_size,
          encoding,
          buffer,
          cluster,
          cluster_max_zoom,
          cluster_properties,
          cluster_radius,
          generate_id,
          line_metrics,
          promote_id,
          tolerance,
          coordinates,
          urls,
          query_parameters,
          use_device_pixel_ratio,
          import_type,
          original_source_url,
          enhanced_security,
          bucket_id,
          object_key,
          byte_length,
          supports_dynamic_layers,
          uploaded_source_filename,
          uploaded_source_layername,
          normalized_source_object_key,
          normalized_source_bytes,
          geostats,
          upload_task_id,
          translated_props,
          arcgis_fetch_strategy,
          uploaded_by,
          was_converted_from_esri_feature_layer,
          created_by,
          changelog,
          temporal
        ) select
          "projectId",
          type,
          attribution,
          bounds,
          maxzoom,
          minzoom,
          url,
          scheme,
          tiles,
          tile_size,
          encoding,
          buffer,
          cluster,
          cluster_max_zoom,
          cluster_properties,
          cluster_radius,
          generate_id,
          line_metrics,
          promote_id,
          tolerance,
          coordinates,
          urls,
          query_parameters,
          use_device_pixel_ratio,
          import_type,
          original_source_url,
          enhanced_security,
          bucket_id,
          object_key,
          byte_length,
          supports_dynamic_layers,
          uploaded_source_filename,
          uploaded_source_layername,
          normalized_source_object_key,
          normalized_source_bytes,
          geostats,
          upload_task_id,
          translated_props,
          arcgis_fetch_strategy,
          uploaded_by,
          was_converted_from_esri_feature_layer,
          created_by,
          changelog,
          temporal
        from
          data_sources
        where
          id = original_data_source_id
        returning
          id
        into
          ds_id;
        if ds_id is null then
          raise exception 'Failed to copy data source. original_data_source_id=%', original_data_source_id;
        end if;
        -- copy data_upload_outputs
        insert into data_upload_outputs (
          data_source_id,
          project_id,
          type,
          created_at,
          url,
          remote,
          is_original,
          size,
          filename,
          original_filename,
          epsg,
          num_features,
          num_invalid_features,
          num_repaired_features,
          was_repaired
        ) select
            ds_id,
            "projectId",
            type,
            created_at,
            url,
            remote,
            is_original,
            size,
            filename,
            original_filename,
            epsg,
            num_features,
            num_invalid_features,
            num_repaired_features,
            was_repaired
          from
            data_upload_outputs
          where
            data_source_id = original_data_source_id;
      else
        ds_id := original_data_source_id;
      end if;
      if isfolder = false then
        -- copy interactivity settings
        insert into interactivity_settings (
          type,
          short_template,
          long_template,
          cursor,
          layers,
          title
        ) select
          type,
          short_template,
          long_template,
          cursor,
          layers,
          title
        from interactivity_settings where id = (select interactivity_settings_id from data_layers where id = (select data_layer_id from table_of_contents_items where id = item_id)) returning id into interactivity_id;
        -- copy data layer
        insert into data_layers (
          project_id,
          data_source_id,
          source_layer,
          sublayer,
          render_under,
          mapbox_gl_styles,
          z_index,
          interactivity_settings_id,
          static_id,
          sublayer_type,
          spatial_type
        ) select
          "projectId",
          ds_id,
          source_layer,
          sublayer,
          render_under,
          mapbox_gl_styles,
          z_index,
          interactivity_id,
          static_id,
          sublayer_type,
          spatial_type
        from data_layers where id = original_data_layer_id
        returning id into data_layer_copy_id;
      end if;
      -- copy toc item
      new_stable_id := create_stable_id();
      -- create new lpath by appending new_stable_id to lpath using ltree api
      new_lpath := lpath || new_stable_id;
      insert into table_of_contents_items (
        path,
        project_id,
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
        enable_download,
        hide_arcgis_rest_link,
        translated_props,
        data_source_type,
        original_source_upload_available,
        copied_from_data_library_template_id
      ) select
        new_lpath,
        "projectId",
        new_stable_id,
        "parentStableId",
        (
          case
            when append_copy_to_name then title || ' (copy)'
            else title
          end
        ),
        is_folder,
        show_radio_children,
        is_click_off_only,
        metadata,
        bounds,
        data_layer_copy_id,
        sort_index,
        hide_children,
        enable_download,
        hide_arcgis_rest_link,
        translated_props,
        data_source_type,
        original_source_upload_available,
        data_library_template_id
      from table_of_contents_items where id = item_id returning id into copy_id;
      return copy_id;
    end;
  $$;

create or replace function public.replace_data_source(
  data_layer_id integer,
  data_source_id integer,
  source_layer text,
  bounds numeric[],
  gl_styles jsonb,
  stableid text
) returns void
  language plpgsql security definer
  as $$
    declare
      old_source_id integer;
      old_source_type text;
      old_metadata_is_dynamic boolean;
      dl_template_id text;
      replacing_reporting_layer boolean := false;
      projectid integer;
      stable_ids text[];
      source_processing_job_key text;
    begin
        -- first, determine if a related table_of_contents_item has
        -- data_library_template_id set. If so, this is a data library template
        -- update and must fan out to copies in other projects (draft and
        -- published) without generating changelog entries or flipping
        -- draft_table_of_contents_has_changes.

        select data_library_template_id into dl_template_id from table_of_contents_items where table_of_contents_items.data_layer_id = replace_data_source.data_layer_id and data_library_template_id is not null limit 1;

        select project_id from data_sources where id = replace_data_source.data_source_id into projectid;

        -- Check to see if this layer is used in reporting
        if dl_template_id is null then
          select
            array_agg(distinct stable_id)
            into stable_ids
          from
            report_cards
            cross join lateral unnest(extract_stable_ids_from_body(report_cards.body)) as stable_id
          where
            report_tab_id in (
              select id from report_tabs where report_id in (
                select id from reports where project_id = projectid
              )
            );
          if stableid = any(coalesce(stable_ids, '{}')) then
            replacing_reporting_layer := true;
          end if;
        end if;


        select data_layers.data_source_id into old_source_id from data_layers where id = replace_data_source.data_layer_id;
        select type into old_source_type from data_sources where id = old_source_id;
        select metadata is null and (old_source_type = 'arcgis-vector' or old_source_type = 'arcgis-dynamic-mapserver') into old_metadata_is_dynamic from table_of_contents_items where table_of_contents_items.data_layer_id = replace_data_source.data_layer_id limit 1;
        insert into archived_data_sources (
          data_source_id,
          data_layer_id,
          version,
          mapbox_gl_style,
          changelog,
          source_layer,
          bounds,
          sublayer,
          sublayer_type,
          spatial_type,
          dynamic_metadata,
          project_id
        ) values (
          old_source_id,
          replace_data_source.data_layer_id,
          (
            select
              coalesce(max(version), 0) + 1
            from
              archived_data_sources
            where archived_data_sources.data_layer_id = replace_data_source.data_layer_id
          ),
          (
            select
              mapbox_gl_styles
            from
              data_layers
            where id = replace_data_source.data_layer_id
          ),
          (select changelog from data_sources where id = replace_data_source.data_source_id),
          (select data_layers.source_layer from data_layers where data_layers.id = replace_data_source.data_layer_id),
          (select table_of_contents_items.bounds from table_of_contents_items where table_of_contents_items.data_layer_id = replace_data_source.data_layer_id and table_of_contents_items.bounds is not null limit 1),
          (select sublayer from data_layers where id = replace_data_source.data_layer_id),
          (select sublayer_type from data_layers where id = replace_data_source.data_layer_id),
          (select spatial_type from data_layers where id = replace_data_source.data_layer_id),
          old_metadata_is_dynamic,
          projectid
        );

        if dl_template_id is not null then
          -- Library updates are "live": suppress draft_table_of_contents_has_changes
          -- and layer:uploaded changelog side effects for the remainder of this
          -- function. Statement-scoped (transaction-local) and cleared before
          -- returning.
          perform set_config('seasketch.skip_library_source_side_effects', 'true', true);

          -- Stamp the template id onto the new source and every source
          -- currently referenced by copies of this template (all versions of
          -- the library source end up stamped, which is what the fan-out below
          -- keys off of).
          update
            data_sources
          set data_library_template_id = dl_template_id
          where
          id = replace_data_source.data_source_id or
          id = any((
            select
              data_layers.data_source_id
            from
              data_layers
            where
              id = any (
                select
                  table_of_contents_items.data_layer_id
                from
                  table_of_contents_items
                where
                  copied_from_data_library_template_id = dl_template_id or
                  data_library_template_id = dl_template_id
              )
          )) or id = any ((
            select
              data_layers.data_source_id
            from
              data_layers
            where
              id = replace_data_source.data_layer_id
          ));
        end if;

        update
          data_layers
        set
          data_source_id = replace_data_source.data_source_id,
          source_layer = replace_data_source.source_layer,
          mapbox_gl_styles = coalesce(
            gl_styles, data_layers.mapbox_gl_styles
          ),
          sublayer = null,
          spatial_type = null
        where
          id = replace_data_source.data_layer_id;

        if dl_template_id is not null then
          -- Fan out to every layer referencing any (stamped) version of the
          -- library source. Covers draft copies, published copies, and copies
          -- stranded on an older version (e.g. after a template rollback).
          update
            data_layers
          set
            data_source_id = replace_data_source.data_source_id,
            source_layer = replace_data_source.source_layer
          where
            id != replace_data_source.data_layer_id and
            data_layers.data_source_id != replace_data_source.data_source_id and
            data_layers.data_source_id in (
              select id from data_sources where data_sources.data_library_template_id = dl_template_id
            );

          -- Update bounds on exactly the TOC items whose layers were swapped
          -- (template + all copies, draft and published).
          update
            table_of_contents_items
          set bounds = replace_data_source.bounds
          where
            table_of_contents_items.data_layer_id in (
              select id from data_layers where data_layers.data_source_id = replace_data_source.data_source_id
            );

          perform set_config('seasketch.skip_library_source_side_effects', 'false', true);
        else
          update
            table_of_contents_items
          set bounds = replace_data_source.bounds
          where
            table_of_contents_items.data_layer_id = replace_data_source.data_layer_id;
        end if;

        if replacing_reporting_layer then
          -- trigger proprocessing graphile-worker job
          insert into source_processing_jobs (data_source_id, project_id) values (replace_data_source.data_source_id, projectid) on conflict do nothing returning job_key into source_processing_job_key;
          if source_processing_job_key is not null then
            PERFORM graphile_worker.add_job(
              'preprocessSource',
              json_build_object('jobKey', source_processing_job_key),
              max_attempts := 1
            );
          end if;
        end if;

    end;
  $$;

create or replace function public.rollback_to_archived_source(
  source_id integer,
  rollback_gl_style boolean
) returns public.table_of_contents_items
  language plpgsql security definer
  as $$
    declare
      pid int;
      source archived_data_sources;
      item_id integer;
      item table_of_contents_items;
      archive archived_data_sources;
      source_type text;
    begin
      select
        project_id,
        type
      into
        pid,
        source_type
      from
        data_sources
      where
        id = rollback_to_archived_source.source_id;

      if session_is_admin(pid) then
        select * into archive from archived_data_sources where data_source_id = rollback_to_archived_source.source_id;
        if archive is null then
          raise exception 'Archived source not found';
        end if;
        select
          id into item_id
        from
          table_of_contents_items
        where
          table_of_contents_items.data_layer_id = archive.data_layer_id;
        update
          data_layers
        set
          data_source_id = rollback_to_archived_source.source_id,
          source_layer = archive.source_layer,
          mapbox_gl_styles = (
            case source_type
              when 'arcgis-dynamic-mapserver' then
                null
              when 'arcgis-vector' then
                null
              when 'arcgis-dynamic-mapserver-vector-sublayer' then
                null
              else
                case when rollback_gl_style then
                  archive.mapbox_gl_style
                else
                  data_layers.mapbox_gl_styles
                end
              end
          ),
          sublayer = archive.sublayer,
          spatial_type = archive.spatial_type
        where
          id = archive.data_layer_id;
        update table_of_contents_items set bounds = archive.bounds where table_of_contents_items.data_layer_id = archive.data_layer_id;
        delete from archived_data_sources where data_source_id = rollback_to_archived_source.source_id;
        delete from archived_data_sources where archived_data_sources.data_layer_id = archive.data_layer_id and version >= archive.version;
        if archive.sublayer is not null then
          update data_layers set sublayer = archive.sublayer, sublayer_type = archive.sublayer_type where id = archive.data_layer_id;
        end if;
        if archive.dynamic_metadata then
          update table_of_contents_items set metadata = null where table_of_contents_items.data_layer_id = archive.data_layer_id and is_draft = true;
        end if;
        delete from esri_feature_layer_conversion_tasks where table_of_contents_item_id = item_id;
        select * from table_of_contents_items where id = item_id into item;
        return item;
      else
        raise exception 'permission denied';
      end if;
    end;
  $$;

-- Restrict bookmark images and link previews when referenced layers (or the
-- project / forum) require authorization the caller does not have.

comment on table public.map_bookmarks is '@omit create,all,many';

create or replace function public._bookmark_layer_stable_ids(
  bookmark public.map_bookmarks
) returns text[]
language plpgsql
immutable
as $$
declare
  result text[] := '{}'::text[];
  sid text;
begin
  if bookmark.id is null then
    return '{}'::text[];
  end if;

  if bookmark.kind = 'layer_link'
     and bookmark.subject_stable_id is not null
     and length(trim(bookmark.subject_stable_id)) > 0 then
    return array[bookmark.subject_stable_id];
  end if;

  if bookmark.visible_data_layers is not null then
    foreach sid in array bookmark.visible_data_layers loop
      if sid is not null and length(trim(sid)) > 0 and not (sid = any(result)) then
        result := array_append(result, sid);
      end if;
    end loop;
  end if;

  if bookmark.layer_names is not null and jsonb_typeof(bookmark.layer_names) = 'object' then
    for sid in
      select jsonb_object_keys(bookmark.layer_names)
    loop
      if sid is not null and length(trim(sid)) > 0 and not (sid = any(result)) then
        result := array_append(result, sid);
      end if;
    end loop;
  end if;

  return result;
end;
$$;

comment on function public._bookmark_layer_stable_ids(public.map_bookmarks) is '@omit';
revoke all on function public._bookmark_layer_stable_ids(public.map_bookmarks) from public;

create or replace function public._toc_item_requires_auth(
  p_project_id integer,
  p_stable_id text
) returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  with toc as (
    select id, path
    from table_of_contents_items
    where project_id = p_project_id
      and stable_id = p_stable_id
      and is_draft = false
    limit 1
  )
  select
    case
      when exists (select 1 from toc) then
        exists (
          select 1
          from toc
          join table_of_contents_items ancestor
            on ancestor.project_id = p_project_id
           and ancestor.is_draft = false
           and ancestor.path @> toc.path
          join access_control_lists acl
            on acl.table_of_contents_item_id = ancestor.id
          where acl.type <> 'public'
        )
      when exists (
        select 1
        from table_of_contents_items
        where project_id = p_project_id
          and stable_id = p_stable_id
          and is_draft = true
      ) then
        true
      else
        false
    end;
$$;

comment on function public._toc_item_requires_auth(integer, text) is '@omit';
revoke all on function public._toc_item_requires_auth(integer, text) from public;

create or replace function public._bookmark_restricted_stable_ids(
  bookmark public.map_bookmarks
) returns text[]
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  layer_ids text[];
  restricted text[];
begin
  if bookmark.id is null then
    return '{}'::text[];
  end if;

  layer_ids := public._bookmark_layer_stable_ids(bookmark);

  if bookmark.kind = 'layer_link' and bookmark.subject_is_draft then
    if session_is_admin(bookmark.project_id) is true then
      return '{}'::text[];
    end if;
    return layer_ids;
  end if;

  if session_has_project_access(bookmark.project_id) is not true then
    return layer_ids;
  end if;

  if session_is_admin(bookmark.project_id) is true then
    return '{}'::text[];
  end if;

  select coalesce(array_agg(u.sid order by u.ord), '{}'::text[])
    into restricted
  from unnest(layer_ids) with ordinality as u(sid, ord)
  where exists (
    select 1
    from table_of_contents_items t
    where t.project_id = bookmark.project_id
      and t.stable_id = u.sid
      and t.is_draft = false
      and not public._session_has_toc_access(t.id)
  ) or (
    not exists (
      select 1
      from table_of_contents_items t
      where t.project_id = bookmark.project_id
        and t.stable_id = u.sid
        and t.is_draft = false
    ) and exists (
      select 1
      from table_of_contents_items t
      where t.project_id = bookmark.project_id
        and t.stable_id = u.sid
        and t.is_draft = true
    )
  );

  return coalesce(restricted, '{}'::text[]);
end;
$$;

comment on function public._bookmark_restricted_stable_ids(public.map_bookmarks) is '@omit';
revoke all on function public._bookmark_restricted_stable_ids(public.map_bookmarks) from public;

create or replace function public._bookmark_image_restricted_for_session(
  bookmark public.map_bookmarks
) returns boolean
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if bookmark.id is null then
    return false;
  end if;

  if bookmark.kind = 'layer_link' and bookmark.subject_is_draft then
    return session_is_admin(bookmark.project_id) is not true;
  end if;

  if session_has_project_access(bookmark.project_id) is not true then
    return true;
  end if;

  if bookmark.post_id is not null and session_is_admin(bookmark.project_id) is not true then
    if exists (
      select 1
      from posts p
      join topics t on t.id = p.topic_id
      join access_control_lists acl on acl.forum_id_read = t.forum_id
      where p.id = bookmark.post_id
        and acl.type <> 'public'
        and not session_on_acl(acl.id)
    ) then
      return true;
    end if;
  end if;

  return coalesce(array_length(public._bookmark_restricted_stable_ids(bookmark), 1), 0) > 0;
end;
$$;

comment on function public._bookmark_image_restricted_for_session(public.map_bookmarks) is '@omit';
revoke all on function public._bookmark_image_restricted_for_session(public.map_bookmarks) from public;

create or replace function public._redact_bookmark_for_session(
  bookmark public.map_bookmarks
) returns public.map_bookmarks
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if bookmark.id is null then
    return null;
  end if;

  if public._bookmark_image_restricted_for_session(bookmark) then
    bookmark.image_id := null;
    bookmark.client_generated_thumbnail := null;
    bookmark.style := '{}'::jsonb;
  end if;

  return bookmark;
end;
$$;

comment on function public._redact_bookmark_for_session(public.map_bookmarks) is '@omit';
revoke all on function public._redact_bookmark_for_session(public.map_bookmarks) from public;

create or replace function public.map_bookmarks_restricted_layer_ids(
  bookmark public.map_bookmarks
) returns text[]
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select public._bookmark_restricted_stable_ids(bookmark);
$$;

comment on function public.map_bookmarks_restricted_layer_ids(public.map_bookmarks) is
  'Stable IDs of layers referenced by this bookmark that require authorization the current session does not have.';

revoke all on function public.map_bookmarks_restricted_layer_ids(public.map_bookmarks) from public;
grant execute on function public.map_bookmarks_restricted_layer_ids(public.map_bookmarks) to seasketch_user, anon;

create or replace function public.map_bookmarks_image_restricted(
  bookmark public.map_bookmarks
) returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select public._bookmark_image_restricted_for_session(bookmark);
$$;

comment on function public.map_bookmarks_image_restricted(public.map_bookmarks) is
  'True when preview images for this bookmark are withheld because one or more referenced layers (or the project/forum) require authorization.';

revoke all on function public.map_bookmarks_image_restricted(public.map_bookmarks) from public;
grant execute on function public.map_bookmarks_image_restricted(public.map_bookmarks) to seasketch_user, anon;

create or replace function public.bookmark_by_id(id uuid)
returns public.map_bookmarks
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  bookmark public.map_bookmarks;
begin
  select * into bookmark
  from map_bookmarks
  where map_bookmarks.id = bookmark_by_id.id;

  if bookmark.id is null then
    return null;
  end if;

  if bookmark.kind = 'layer_link'
     and bookmark.subject_is_draft
     and session_is_admin(bookmark.project_id) is not true then
    return null;
  end if;

  return public._redact_bookmark_for_session(bookmark);
end;
$$;

comment on function public.bookmark_by_id(id uuid) is
  'Fetch one map bookmark. Draft layer links are returned only to project administrators. Preview images and style are withheld when referenced layers require authorization the caller lacks.';

create or replace function public.posts_map_bookmarks(post public.posts)
returns setof public.map_bookmarks
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select (public._redact_bookmark_for_session(mb)).*
  from map_bookmarks mb
  where mb.id = any(post.bookmark_attachment_ids)
    and not (
      mb.kind = 'layer_link'
      and mb.subject_is_draft
      and session_is_admin(mb.project_id) is not true
    );
$$;

create or replace function public.layer_link_access(id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  bookmark public.map_bookmarks;
begin
  select * into bookmark
  from map_bookmarks
  where map_bookmarks.id = layer_link_access.id;

  if bookmark.id is null then
    return 'missing';
  end if;

  if bookmark.kind = 'layer_link' and bookmark.subject_is_draft then
    if session_is_admin(bookmark.project_id) is true then
      return 'ok';
    end if;
    return 'admins_only';
  end if;

  if bookmark.kind = 'layer_link' then
    if session_has_project_access(bookmark.project_id) is not true
       or coalesce(array_length(public._bookmark_restricted_stable_ids(bookmark), 1), 0) > 0 then
      return 'restricted';
    end if;
  end if;

  return 'ok';
end;
$$;

comment on function public.layer_link_access(id uuid) is
  'ok, admins_only, restricted, or missing. Draft layer links are admins_only for non-admins; published layer links with restricted ACLs are restricted when the caller lacks access.';

create or replace function public.bookmark_link_preview(
  slug text,
  id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  bookmark public.map_bookmarks;
  project_name text;
  project_access text;
  logo text;
  names text[];
  title text;
  description text;
  shown text;
  extra int;
  width int;
  height int;
  requires_auth boolean := false;
begin
  select map_bookmarks.* into bookmark
  from map_bookmarks
  join projects on projects.id = map_bookmarks.project_id
  where map_bookmarks.id = bookmark_link_preview.id
    and projects.slug = bookmark_link_preview.slug
    and projects.is_deleted is not true;

  if bookmark.id is null then
    return null;
  end if;

  select
    projects.name,
    projects.access_control::text,
    case
      when projects.logo_url ~* '^https?://[^[:space:]<>"'']+$'
        then projects.logo_url
      else null
    end
  into project_name, project_access, logo
  from projects
  where projects.id = bookmark.project_id;

  if project_name is null or length(trim(project_name)) = 0 then
    project_name := 'SeaSketch';
  end if;

  select coalesce(array_agg(value order by value), '{}')
    into names
  from jsonb_each_text(coalesce(bookmark.layer_names, '{}'::jsonb))
  where length(trim(value)) > 0;

  if project_access is distinct from 'public' then
    requires_auth := true;
  elsif bookmark.kind = 'layer_link' and bookmark.subject_is_draft then
    requires_auth := true;
  elsif bookmark.kind = 'layer_link' then
    requires_auth := exists (
      select 1
      from unnest(public._bookmark_layer_stable_ids(bookmark)) as sid
      where public._toc_item_requires_auth(bookmark.project_id, sid)
    );
  else
    requires_auth := exists (
      select 1
      from unnest(public._bookmark_layer_stable_ids(bookmark)) as sid
      where public._toc_item_requires_auth(bookmark.project_id, sid)
    ) or (
      bookmark.post_id is not null and exists (
        select 1
        from posts p
        join topics t on t.id = p.topic_id
        join access_control_lists acl on acl.forum_id_read = t.forum_id
        where p.id = bookmark.post_id
          and acl.type <> 'public'
      )
    );
  end if;

  if requires_auth then
    if bookmark.kind = 'layer_link' then
      title := nullif(trim(bookmark.layer_names ->> bookmark.subject_stable_id), '');
      if title is null and array_length(names, 1) is not null then
        title := names[1];
      end if;
      title := coalesce(title, 'Map layer');
    else
      title := 'Map bookmark';
    end if;
    return jsonb_build_object(
      'title', title,
      'description', 'Bookmark requires authentication to access',
      'imageUrl', coalesce(logo, 'https://www.seasketch.org/logo512.png')
    );
  end if;

  if bookmark.kind = 'layer_link' then
    title := nullif(trim(bookmark.layer_names ->> bookmark.subject_stable_id), '');
    if title is null and array_length(names, 1) is not null then
      title := names[1];
    end if;
    title := coalesce(title, 'Map layer');
    description := title || ' on the ' || project_name || ' map.';
  else
    title := 'Map bookmark';
    if array_length(names, 1) is null then
      description := 'A saved view of the ' || project_name || ' map.';
    else
      extra := greatest(array_length(names, 1) - 3, 0);
      shown := array_to_string(names[1:least(3, array_length(names, 1))], ', ');
      if extra > 0 then
        shown := shown || ' and ' || extra::text || ' more';
      end if;
      description := shown || ' on the ' || project_name || ' map.';
    end if;
  end if;

  if array_length(bookmark.map_dimensions, 1) = 2
     and bookmark.map_dimensions[1] > 0
     and bookmark.map_dimensions[2] > 0 then
    width := bookmark.map_dimensions[1];
    height := bookmark.map_dimensions[2];
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'title', title,
    'description', left(description, 240),
    'imageId', nullif(bookmark.image_id, ''),
    'width', width,
    'height', height
  ));
end;
$$;

comment on function public.bookmark_link_preview(slug text, id uuid) is
  'Title, description, and image for a shareable map link. Draft layer links, restricted layers, and bookmarks containing any layer requiring authentication omit the map screenshot and use an authentication note with the project logo.';

