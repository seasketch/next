--! Previous: sha1:56c8a07cfdbf656c2f79cf1e0a7dcbb6b2be03ed
--! Hash: sha1:bedd6a6c369c75540b967080a04749588f74a056
--! Message: restrict-bookmark-access

-- Enter migration here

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
