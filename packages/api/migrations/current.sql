-- Enter migration here

-- Returning a sketch class to geoprocessing clipping leaves its
-- sketch_class_geographies row in place. That leftover row is not current
-- use: the class no longer clips or previews with the geography. Treat only
-- classes that still clip or preview as users of the geography, and drop
-- leftover join rows when the geography is deleted so the foreign key does
-- not keep unused geographies (and their clipping layers) undeletable.

create or replace function project_geography_sketch_classes(geography project_geography)
returns setof sketch_classes
language sql
security definer
stable
as $$
  select sc.*
  from sketch_classes sc
  join sketch_class_geographies scg
    on scg.sketch_class_id = sc.id
  where scg.geography_id = geography.id
    and (
      sc.is_geography_clipping_enabled
      or coalesce(sc.preview_new_reports, false)
    );
$$;

comment on function project_geography_sketch_classes is '@simpleCollections only';
grant execute on function project_geography_sketch_classes to anon;

create or replace function clear_unused_sketch_class_geographies()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  delete from sketch_class_geographies scg
  using sketch_classes sc
  where scg.geography_id = old.id
    and sc.id = scg.sketch_class_id
    and not sc.is_geography_clipping_enabled
    and not coalesce(sc.preview_new_reports, false);
  return old;
end;
$$;

drop trigger if exists clear_unused_sketch_class_geographies on project_geography;
create trigger clear_unused_sketch_class_geographies
before delete on project_geography
for each row
execute function clear_unused_sketch_class_geographies();
