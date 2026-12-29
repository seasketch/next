-- Enter migration here

create or replace function trg_changelog_table_of_contents_items_metadata()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp
as $$
declare
  v_editor int;
begin
  if not new.is_draft then
    return new;
  end if;
  -- Regular folders have no metadata UI. Hide-children folders act as layers.
  if new.is_folder and not new.hide_children then
    return new;
  end if;
  if old.metadata is not distinct from new.metadata then
    return new;
  end if;

  v_editor := nullif(current_setting('session.user_id', true), '')::int;
  if v_editor is null then
    return new;
  end if;

  perform record_changelog(
    new.project_id,
    v_editor,
    'table_of_contents_items',
    new.id,
    'layer:metadata'::change_log_field_group,
    '{}'::jsonb,
    '{}'::jsonb,
    old.metadata,
    new.metadata,
    null
  );

  return new;
end;
$$;

comment on function trg_changelog_table_of_contents_items_metadata() is
  'Draft layer and hide-children folder TOC metadata edits; full metadata json in from_blob/to_blob.';
