--! Previous: sha1:bedd6a6c369c75540b967080a04749588f74a056
--! Hash: sha1:76e703a6b10314f22c00b28f9e7ae88a04a93f1f
--! Message: optimize-layers-and-sources-for-items-acl

-- Optimize TOC and layer/source ACL resolution for large layer lists.
--
-- Previously, projects_data_layers_for_items and projects_data_sources_for_items
-- invoked _session_on_toc_item_acl(path) once per requested TOC item. After five
-- invocations PostgreSQL switched to a generic plan that sequentially scanned
-- access_control_lists across all projects for every TOC item, turning large
-- layer lists (700+ items) into ~10s queries. projects_table_of_contents_items
-- similarly scanned all non-public ACLs across every project.

CREATE INDEX IF NOT EXISTS access_control_lists_project_non_public_toc_idx
  ON public.access_control_lists (project_id, table_of_contents_item_id)
  WHERE table_of_contents_item_id IS NOT NULL AND type <> 'public';

CREATE INDEX IF NOT EXISTS table_of_contents_items_published_path_btree_idx
  ON public.table_of_contents_items (path)
  WHERE is_draft = false;

CREATE OR REPLACE FUNCTION public._session_on_toc_item_acl(lpath public.ltree) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE
    WHEN lpath IS NULL THEN false
    ELSE NOT EXISTS (
      SELECT 1
      FROM generate_series(1, nlevel(lpath)) AS lvl
      JOIN table_of_contents_items anc
        ON anc.path = subpath(lpath, 0, lvl)
       AND anc.is_draft = false
      JOIN access_control_lists acl
        ON acl.table_of_contents_item_id = anc.id
      WHERE acl.type <> 'public'
        AND NOT COALESCE(session_on_acl(acl.id), false)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public._session_has_toc_access(item_id integer) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  WITH toc AS (
    SELECT id, project_id, path
    FROM table_of_contents_items
    WHERE id = item_id AND NOT is_draft
  )
  SELECT
    EXISTS (SELECT 1 FROM toc)
    AND NOT EXISTS (
      SELECT 1
      FROM toc
      CROSS JOIN LATERAL generate_series(1, nlevel(toc.path)) AS lvl
      JOIN table_of_contents_items parent
        ON parent.project_id = toc.project_id
       AND parent.is_draft = false
       AND parent.path = subpath(toc.path, 0, lvl)
      JOIN access_control_lists acl
        ON acl.table_of_contents_item_id = parent.id
      WHERE acl.type <> 'public'
        AND NOT COALESCE(session_on_acl(acl.id), false)
    );
$$;

CREATE OR REPLACE FUNCTION public._project_accessible_toc_data_layer_ids(
  p_project_id integer,
  p_toc_item_ids integer[]
) RETURNS integer[]
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_user_id int;
  v_blocked_paths ltree[];
  v_layer_ids int[];
begin
  if p_toc_item_ids is null or cardinality(p_toc_item_ids) = 0 then
    return '{}'::int[];
  end if;

  if session_is_admin(p_project_id) then
    select array_agg(data_layer_id)
    into v_layer_ids
    from table_of_contents_items
    where project_id = p_project_id
      and data_layer_id is not null
      and id = any(p_toc_item_ids);
    return coalesce(v_layer_ids, '{}'::int[]);
  end if;

  if not session_has_project_access(p_project_id) then
    raise 'Access denied';
  end if;

  v_user_id := nullif(current_setting('session.user_id', true), '')::int;

  select array_agg(anc.path)
  into v_blocked_paths
  from access_control_lists acl
  join table_of_contents_items anc
    on anc.id = acl.table_of_contents_item_id
  where acl.project_id = p_project_id
    and acl.table_of_contents_item_id is not null
    and acl.type <> 'public'
    and anc.project_id = p_project_id
    and anc.is_draft = false
    and anc.path is not null
    and not (
      acl.type = 'group'
      and v_user_id is not null
      and exists (
        select 1
        from access_control_list_groups aclg
        join project_group_members pgm on pgm.group_id = aclg.group_id
        where aclg.access_control_list_id = acl.id
          and pgm.user_id = v_user_id
      )
    );

  if v_blocked_paths is null then
    select array_agg(data_layer_id)
    into v_layer_ids
    from table_of_contents_items
    where project_id = p_project_id
      and is_draft = false
      and data_layer_id is not null
      and path is not null
      and id = any(p_toc_item_ids);
  else
    with blocked(path) as (
      select unnest(v_blocked_paths)
    ),
    candidates as (
      select t.id, t.data_layer_id, t.path
      from table_of_contents_items t
      where t.project_id = p_project_id
        and t.is_draft = false
        and t.data_layer_id is not null
        and t.path is not null
        and t.id = any(p_toc_item_ids)
    ),
    denied as (
      select distinct c.id
      from candidates c
      cross join lateral generate_series(1, nlevel(c.path)) as lvl
      join blocked b on b.path = subpath(c.path, 0, lvl)
    )
    select array_agg(c.data_layer_id)
    into v_layer_ids
    from candidates c
    where not exists (select 1 from denied d where d.id = c.id);
  end if;

  return coalesce(v_layer_ids, '{}'::int[]);
end;
$$;

REVOKE ALL ON FUNCTION public._project_accessible_toc_data_layer_ids(integer, integer[]) FROM PUBLIC;
COMMENT ON FUNCTION public._project_accessible_toc_data_layer_ids(integer, integer[]) IS '@omit';

CREATE OR REPLACE FUNCTION public.projects_data_layers_for_items(
  p public.projects,
  table_of_contents_item_ids integer[]
) RETURNS SETOF public.data_layers
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  layer_ids int[];
begin
  layer_ids := public._project_accessible_toc_data_layer_ids(
    p.id,
    table_of_contents_item_ids
  );
  if cardinality(layer_ids) = 0 then
    return;
  end if;
  return query
    select *
    from data_layers
    where id = any(layer_ids);
end;
$$;

CREATE OR REPLACE FUNCTION public.projects_data_sources_for_items(
  p public.projects,
  table_of_contents_item_ids integer[]
) RETURNS SETOF public.data_sources
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  layer_ids int[];
  source_ids int[];
begin
  layer_ids := public._project_accessible_toc_data_layer_ids(
    p.id,
    table_of_contents_item_ids
  );
  if cardinality(layer_ids) = 0 then
    return;
  end if;
  select array_agg(distinct data_source_id)
  into source_ids
  from data_layers
  where id = any(layer_ids);
  if source_ids is null or cardinality(source_ids) = 0 then
    return;
  end if;
  return query
    select *
    from data_sources
    where id = any(source_ids);
end;
$$;

CREATE OR REPLACE FUNCTION public.projects_table_of_contents_items(p public.projects) RETURNS SETOF public.table_of_contents_items
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_user_id int;
  v_blocked_paths ltree[];
begin
  if session_is_admin(p.id) then
    return query
      select *
      from table_of_contents_items
      where project_id = p.id and is_draft = false;
    return;
  end if;

  v_user_id := nullif(current_setting('session.user_id', true), '')::int;

  select array_agg(anc.path)
  into v_blocked_paths
  from access_control_lists acl
  join table_of_contents_items anc
    on anc.id = acl.table_of_contents_item_id
  where acl.project_id = p.id
    and acl.table_of_contents_item_id is not null
    and acl.type <> 'public'
    and anc.project_id = p.id
    and anc.is_draft = false
    and anc.path is not null
    and not (
      acl.type = 'group'
      and v_user_id is not null
      and exists (
        select 1
        from access_control_list_groups aclg
        join project_group_members pgm on pgm.group_id = aclg.group_id
        where aclg.access_control_list_id = acl.id
          and pgm.user_id = v_user_id
      )
    );

  if v_blocked_paths is null then
    return query
      select *
      from table_of_contents_items
      where project_id = p.id and is_draft = false;
  else
    return query
      with blocked(path) as (
        select unnest(v_blocked_paths)
      ),
      toc_items as (
        select *
        from table_of_contents_items
        where project_id = p.id and is_draft = false
      ),
      denied as (
        select distinct t.id
        from toc_items t
        cross join lateral generate_series(1, nlevel(t.path)) as lvl
        join blocked b on b.path = subpath(t.path, 0, lvl)
        where t.path is not null
      )
      select t.*
      from toc_items t
      where not exists (select 1 from denied d where d.id = t.id);
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.data_layers_sprites(l public.data_layers) RETURNS SETOF public.sprites
    LANGUAGE sql STABLE
    AS $$
  select *
  from sprites
  where cardinality(l.sprite_ids) > 0
    and id = any(l.sprite_ids);
$$;
