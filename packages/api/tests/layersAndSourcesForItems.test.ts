import { sql, DatabaseTransactionConnectionType } from "slonik";
import { createPool } from "./pool";
import {
  clearSession,
  createGroup,
  createSession,
  createUser,
  limitToGroup,
  projectTransaction,
  uniqueSlug,
} from "./helpers";
import nanoid from "nanoid";

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
const stableId = nanoid.customAlphabet(alphabet, 9);

const pool = createPool("test");

// Budgets generous enough to avoid CI jitter while still failing the
// pre-fix per-row Seq Scan plan (~1.5-5s per call at this scale).
const LARGE_PROJECT_LAYERS_BUDGET_MS = 500;
const LARGE_PROJECT_SOURCES_BUDGET_MS = 500;
const LARGE_PROJECT_TOC_BUDGET_MS = 500;

async function timeMs<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - start };
}

function planContainsSeqScanOn(planNode: any, relationName: string): boolean {
  if (!planNode || typeof planNode !== "object") {
    return false;
  }
  if (
    planNode["Node Type"] === "Seq Scan" &&
    planNode["Relation Name"] === relationName
  ) {
    return true;
  }
  if (Array.isArray(planNode.Plans)) {
    return planNode.Plans.some((child: any) =>
      planContainsSeqScanOn(child, relationName)
    );
  }
  return false;
}

describe("layersAndSourcesForItems access control and correctness", () => {
  test("respects folder ACL inheritance, individual ACLs, group membership, and admin override", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [memberId, outsiderId]) => {
        await createSession(conn, adminId, true, false, projectId);
        const groupId = await createGroup(conn, projectId, "Scientists", [
          memberId,
        ]);

        const createLayerItem = async (
          title: string,
          parentStableId?: string
        ) => {
          const sourceId = await conn.oneFirst<number>(
            sql`insert into data_sources (project_id, type, url)
              values (${projectId}, 'arcgis-raster-tiles', ${`https://example.com/${stableId()}/MapServer`})
              returning id`
          );
          const layerId = await conn.oneFirst<number>(
            sql`insert into data_layers (project_id, data_source_id)
              values (${projectId}, ${sourceId})
              returning id`
          );
          const sid = stableId();
          const draftId = await conn.oneFirst<number>(
            parentStableId
              ? sql`insert into table_of_contents_items (project_id, title, is_folder, data_layer_id, stable_id, parent_stable_id)
                  values (${projectId}, ${title}, false, ${layerId}, ${sid}, ${parentStableId})
                  returning id`
              : sql`insert into table_of_contents_items (project_id, title, is_folder, data_layer_id, stable_id)
                  values (${projectId}, ${title}, false, ${layerId}, ${sid})
                  returning id`
          );
          return { sourceId, layerId, stableId: sid, draftId };
        };

        const createFolder = async (title: string, parentStableId?: string) => {
          const sid = stableId();
          const draftId = await conn.oneFirst<number>(
            parentStableId
              ? sql`insert into table_of_contents_items (project_id, title, is_folder, stable_id, parent_stable_id)
                  values (${projectId}, ${title}, true, ${sid}, ${parentStableId})
                  returning id`
              : sql`insert into table_of_contents_items (project_id, title, is_folder, stable_id)
                  values (${projectId}, ${title}, true, ${sid})
                  returning id`
          );
          return { stableId: sid, draftId };
        };

        const publicFolder = await createFolder("Public Folder");
        const publicLayer = await createLayerItem(
          "Public Layer",
          publicFolder.stableId
        );

        const groupFolder = await createFolder("Group Folder");
        const nestedSubfolder = await createFolder(
          "Nested Subfolder",
          groupFolder.stableId
        );
        const groupInheritedLayer = await createLayerItem(
          "Group Inherited Layer",
          nestedSubfolder.stableId
        );

        const adminFolder = await createFolder("Admin Folder");
        const adminInheritedLayer = await createLayerItem(
          "Admin Inherited Layer",
          adminFolder.stableId
        );

        const directGroupLayer = await createLayerItem(
          "Direct Group Layer",
          publicFolder.stableId
        );

        await limitToGroup(
          conn,
          "table_of_contents_item_id",
          groupFolder.draftId,
          groupId
        );
        await limitToGroup(
          conn,
          "table_of_contents_item_id",
          directGroupLayer.draftId,
          groupId
        );
        await conn.any(
          sql`update access_control_lists
            set type = 'admins_only'
            where table_of_contents_item_id = ${adminFolder.draftId}`
        );

        await conn.any(sql`select publish_table_of_contents(${projectId})`);

        // Also add an unpublished draft-only layer to verify non-admins cannot read it
        const draftOnlyLayer = await createLayerItem("Draft Only Layer");

        const publishedItems = await conn.any<{
          id: number;
          stable_id: string;
          data_layer_id: number | null;
          data_source_id: number | null;
        }>(
          sql`select t.id, t.stable_id, t.data_layer_id, dl.data_source_id
            from table_of_contents_items t
            left join data_layers dl on dl.id = t.data_layer_id
            where t.project_id = ${projectId} and t.is_draft = false`
        );
        const publishedIds = publishedItems.map((r) => r.id);
        const allIdsIncludingDraft = [...publishedIds, draftOnlyLayer.draftId];

        const publishedLayerIdByStable = new Map<string, number>();
        const publishedSourceIdByStable = new Map<string, number>();
        for (const row of publishedItems) {
          if (row.data_layer_id != null) {
            publishedLayerIdByStable.set(row.stable_id, row.data_layer_id);
          }
          if (row.data_source_id != null) {
            publishedSourceIdByStable.set(row.stable_id, row.data_source_id);
          }
        }

        const queryLayersAndSources = async (ids: number[]) => {
          const layerIds = await conn.anyFirst<number>(
            sql`select dl.id
              from projects p,
                   lateral projects_data_layers_for_items(p, ${sql.array(ids, "int4")}) dl
              where p.id = ${projectId}
              order by dl.id`
          );
          const sourceIds = await conn.anyFirst<number>(
            sql`select ds.id
              from projects p,
                   lateral projects_data_sources_for_items(p, ${sql.array(ids, "int4")}) ds
              where p.id = ${projectId}
              order by ds.id`
          );
          const tocStableIds = await conn.anyFirst<string>(
            sql`select t.stable_id
              from projects p,
                   lateral projects_table_of_contents_items(p) t
              where p.id = ${projectId}
              order by t.stable_id`
          );
          return { layerIds: [...layerIds], sourceIds: [...sourceIds], tocStableIds: [...tocStableIds] };
        };

        // 1. Anonymous user: only public layer & public folder, never draft-only or restricted layers
        await clearSession(conn);
        await createSession(conn);
        const anonRes = await queryLayersAndSources(allIdsIncludingDraft);
        expect(anonRes.layerIds).toEqual([
          publishedLayerIdByStable.get(publicLayer.stableId),
        ]);
        expect(anonRes.sourceIds).toEqual([
          publishedSourceIdByStable.get(publicLayer.stableId),
        ]);
        expect([...anonRes.tocStableIds].sort()).toEqual(
          [publicFolder.stableId, publicLayer.stableId].sort()
        );

        // 2. Signed-in non-member outsider: same as anon
        await clearSession(conn);
        await createSession(conn, outsiderId, true, false, projectId);
        const outsiderRes = await queryLayersAndSources(allIdsIncludingDraft);
        expect(outsiderRes.layerIds).toEqual(anonRes.layerIds);
        expect(outsiderRes.sourceIds).toEqual(anonRes.sourceIds);
        expect([...outsiderRes.tocStableIds].sort()).toEqual(
          [...anonRes.tocStableIds].sort()
        );

        // 3. Group member: public + group-inherited + direct-group, NOT admins_only or draft-only
        await clearSession(conn);
        await createSession(conn, memberId, true, false, projectId);
        const memberRes = await queryLayersAndSources(allIdsIncludingDraft);
        const expectedMemberLayers = [
          publishedLayerIdByStable.get(publicLayer.stableId)!,
          publishedLayerIdByStable.get(groupInheritedLayer.stableId)!,
          publishedLayerIdByStable.get(directGroupLayer.stableId)!,
        ].sort((a, b) => a - b);
        const expectedMemberSources = [
          publishedSourceIdByStable.get(publicLayer.stableId)!,
          publishedSourceIdByStable.get(groupInheritedLayer.stableId)!,
          publishedSourceIdByStable.get(directGroupLayer.stableId)!,
        ].sort((a, b) => a - b);
        expect(memberRes.layerIds).toEqual(expectedMemberLayers);
        expect(memberRes.sourceIds).toEqual(expectedMemberSources);
        expect([...memberRes.tocStableIds].sort()).toEqual(
          [
            publicFolder.stableId,
            publicLayer.stableId,
            groupFolder.stableId,
            nestedSubfolder.stableId,
            groupInheritedLayer.stableId,
            directGroupLayer.stableId,
          ].sort()
        );

        // 4. Project admin: sees all published layers AND draft-only layer
        await clearSession(conn);
        await createSession(conn, adminId, true, false, projectId);
        const adminRes = await queryLayersAndSources(allIdsIncludingDraft);
        expect(adminRes.layerIds).toHaveLength(5);
        expect(adminRes.layerIds).toContain(draftOnlyLayer.layerId);
        expect(adminRes.sourceIds).toHaveLength(5);
        expect(adminRes.tocStableIds).toHaveLength(8); // all 8 published items (4 folders + 4 layers)

        // 5. Empty input returns empty set without error
        const emptyRes = await queryLayersAndSources([]);
        expect(emptyRes.layerIds).toEqual([]);
        expect(emptyRes.sourceIds).toEqual([]);
      }
    );
  });

  test("rejects unauthorized access to private projects", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId, [approvedUserId]) => {
        const unapprovedUserId = await createUser(conn);
        await createSession(conn, adminId, true, false, projectId);
        const sourceId = await conn.oneFirst<number>(
          sql`insert into data_sources (project_id, type, url)
            values (${projectId}, 'arcgis-raster-tiles', 'https://example.com/private/MapServer')
            returning id`
        );
        const layerId = await conn.oneFirst<number>(
          sql`insert into data_layers (project_id, data_source_id)
            values (${projectId}, ${sourceId})
            returning id`
        );
        await conn.any(
          sql`insert into table_of_contents_items (project_id, title, is_folder, data_layer_id, stable_id)
            values (${projectId}, 'Private Layer', false, ${layerId}, ${stableId()})`
        );
        await conn.any(sql`select publish_table_of_contents(${projectId})`);
        const publishedTocId = await conn.oneFirst<number>(
          sql`select id from table_of_contents_items
            where project_id = ${projectId} and is_draft = false`
        );

        // Make project listed so non-members can resolve the projects row in GraphQL
        await conn.any(
          sql`update projects set is_listed = true where id = ${projectId}`
        );

        // Unapproved participant: must raise Access denied
        await clearSession(conn);
        await createSession(conn, unapprovedUserId, true, false, projectId);
        await conn.any(sql`savepoint before_unapproved_layers`);
        await expect(
          conn.any(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array([publishedTocId], "int4")}) dl
              where p.id = ${projectId}`
          )
        ).rejects.toThrow(/Access denied/);
        await conn.any(sql`rollback to savepoint before_unapproved_layers`);

        await conn.any(sql`savepoint before_unapproved_sources`);
        await expect(
          conn.any(
            sql`select ds.id from projects p,
              lateral projects_data_sources_for_items(p, ${sql.array([publishedTocId], "int4")}) ds
              where p.id = ${projectId}`
          )
        ).rejects.toThrow(/Access denied/);
        await conn.any(sql`rollback to savepoint before_unapproved_sources`);

        // Approved participant: succeeds
        await clearSession(conn);
        await createSession(conn, approvedUserId, true, false, projectId);
        const approvedLayers = await conn.anyFirst<number>(
          sql`select dl.id from projects p,
            lateral projects_data_layers_for_items(p, ${sql.array([publishedTocId], "int4")}) dl
            where p.id = ${projectId}`
        );
        expect(approvedLayers).toHaveLength(1);
      }
    );
  });
});

describe("layersAndSourcesForItems performance at production-like scale", () => {
  jest.setTimeout(120000);

  async function seedBackgroundNoise(
    conn: DatabaseTransactionConnectionType,
    ownerId: number,
    bgProjects: number,
    itemsPerProject: number
  ) {
    // Seed multi-tenant background rows (TOC items + non-public ACLs across
    // other projects) so Postgres faces realistic table statistics where a
    // full-table Seq Scan on access_control_lists would be clearly visible.
    await conn.any(sql`set local session_replication_role = replica`);
    for (let bg = 0; bg < bgProjects; bg++) {
      const slug = uniqueSlug();
      const bgPid = await conn.oneFirst<number>(
        sql`insert into projects (name, slug, access_control, support_email, creator_id)
          values (${`Perf BG ${bg}`}, ${slug}, 'public', 'perf@example.com', ${ownerId})
          returning id`
      );
      const bgSrc = await conn.oneFirst<number>(
        sql`insert into data_sources (project_id, type, url)
          values (${bgPid}, 'arcgis-raster-tiles', ${`https://example.com/bg_${bg}/MapServer`})
          returning id`
      );
      await conn.any(
        sql`with new_is as (
            insert into interactivity_settings (type)
            select 'NONE'::interactivity_type from generate_series(1, ${itemsPerProject})
            returning id
          ), new_layers as (
            insert into data_layers (project_id, data_source_id, interactivity_settings_id)
            select ${bgPid}, ${bgSrc}, id from new_is
            returning id
          ), numbered as (
            select id as layer_id, row_number() over () as rn from new_layers
          )
          insert into table_of_contents_items (
            project_id, is_draft, is_folder, data_layer_id, title, stable_id, path, sort_index
          )
          select
            ${bgPid},
            (rn > ${Math.floor(itemsPerProject / 2)}),
            false,
            layer_id,
            'BG Layer ' || rn,
            'bg' || ${bg} || '_' || rn,
            ('bg' || ${bg} || '_r' || ((rn - 1) % 10 + 1) || '.bg' || ${bg} || '_' || rn)::ltree,
            rn
          from numbered`
      );
      await conn.any(
        sql`insert into access_control_lists (project_id, table_of_contents_item_id, type)
          select
            ${bgPid},
            id,
            case
              when id % 10 = 0 then 'admins_only'::access_control_list_type
              when id % 5 = 0 then 'group'::access_control_list_type
              else 'public'::access_control_list_type
            end
          from table_of_contents_items
          where project_id = ${bgPid}`
      );
    }
    await conn.any(sql`set local session_replication_role = origin`);
  }

  async function seedLargeMpattLikeProject(
    conn: DatabaseTransactionConnectionType,
    projectId: number
  ) {
    // Mirror mpatt: 89 nested folders + 681 layers (770 TOC items) across
    // 534 data sources mixing Esri (raster tiles, vector, dynamic mapserver)
    // and SeaSketch (MVT, raster, vector) sources.
    await conn.any(sql`set local session_replication_role = replica`);

    const sourceRows = await conn.any<{ id: number; type: string }>(
      sql`insert into data_sources (
            project_id, type, url, import_type, byte_length, original_source_url
          )
          select
            ${projectId},
            case
              when i <= 229 then 'arcgis-raster-tiles'
              when i <= 371 then 'arcgis-vector'
              when i <= 465 then 'seasketch-mvt'
              when i <= 511 then 'seasketch-raster'
              when i <= 531 then 'arcgis-dynamic-mapserver'
              else 'seasketch-vector'
            end,
            'https://example.com/src/' || i,
            case when (i > 371 and i <= 511) or i > 531 then 'upload' else null end,
            case when (i > 371 and i <= 511) or i > 531 then 102400 else null end,
            case when i > 371 and i <= 465 then 'https://uploads.example.com/' || i else null end
          from generate_series(1, 534) as i
          returning id, type::text`
    );

    const sourceIds = sourceRows.map((r) => r.id);
    const sourceTypes = sourceRows.map((r) => r.type);

    // 89 folders (3 levels deep)
    await conn.any(
      sql`insert into table_of_contents_items (
            project_id, is_draft, is_folder, title, stable_id, path, sort_index
          )
          select
            ${projectId},
            false,
            true,
            'Folder ' || i,
            'lgf_' || ${projectId} || '_' || i,
            (case
              when i <= 10 then 'lgf_' || ${projectId} || '_' || i
              when i <= 40 then 'lgf_' || ${projectId} || '_' || ((i % 10) + 1) || '.lgf_' || ${projectId} || '_' || i
              else 'lgf_' || ${projectId} || '_' || ((i % 10) + 1) || '.lgf_' || ${projectId} || '_' || (11 + (i % 30)) || '.lgf_' || ${projectId} || '_' || i
            end)::ltree,
            i
          from generate_series(1, 89) as i`
    );

    // 681 layers (first 534 one-to-one with sources, remaining 147 sublayers on dynamic mapservers)
    const layerSourceIds: number[] = [];
    const layerSourceTypes: string[] = [];
    for (let i = 0; i < 681; i++) {
      const idx = i < 534 ? i : 511 + ((i - 534) % 20);
      layerSourceIds.push(sourceIds[idx]);
      layerSourceTypes.push(sourceTypes[idx]);
    }

    await conn.any(
      sql`with input_rows as (
            select
              row_number() over () as rn,
              src_id,
              src_type
            from unnest(
              ${sql.array(layerSourceIds, "int4")},
              ${sql.array(layerSourceTypes, "text")}
            ) as t(src_id, src_type)
          ), new_is as (
            insert into interactivity_settings (type)
            select 'NONE'::interactivity_type from input_rows
            returning id
          ), is_numbered as (
            select id as is_id, row_number() over () as rn from new_is
          ), new_layers as (
            insert into data_layers (
              project_id, data_source_id, interactivity_settings_id, sublayer, source_layer, mapbox_gl_styles
            )
            select
              ${projectId},
              ir.src_id,
              isn.is_id,
              case when ir.src_type = 'arcgis-dynamic-mapserver' then ((ir.rn % 15) + 1)::text else null end,
              case when ir.src_type = 'seasketch-mvt' then 'layer0' else null end,
              case when ir.src_type in ('seasketch-mvt', 'seasketch-vector')
                then '[{"type":"fill","paint":{"fill-color":"#3388ff"}}]'::jsonb
                else null
              end
            from input_rows ir
            join is_numbered isn on isn.rn = ir.rn
            returning id
          ), layers_numbered as (
            select id as layer_id, row_number() over () as rn from new_layers
          )
          insert into table_of_contents_items (
            project_id, is_draft, is_folder, data_layer_id, title, stable_id, path, sort_index
          )
          select
            ${projectId},
            false,
            false,
            ln.layer_id,
            'Layer ' || ln.rn,
            'lgl_' || ${projectId} || '_' || ln.rn,
            ('lgf_' || ${projectId} || '_' || ((ln.rn % 10) + 1)
              || '.lgf_' || ${projectId} || '_' || (11 + (ln.rn % 30))
              || '.lgf_' || ${projectId} || '_' || (41 + (ln.rn % 49))
              || '.lgl_' || ${projectId} || '_' || ln.rn)::ltree,
            ln.rn
          from layers_numbered ln`
    );

    await conn.any(
      sql`insert into access_control_lists (project_id, table_of_contents_item_id, type)
          select ${projectId}, id, 'public'::access_control_list_type
          from table_of_contents_items
          where project_id = ${projectId}`
    );

    await conn.any(sql`set local session_replication_role = origin`);
  }

  test("770-item project stays fast for anon (all-public and restricted) with no ACL Seq Scan", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [memberId]) => {
        await seedBackgroundNoise(conn, adminId, 20, 600);
        await seedLargeMpattLikeProject(conn, projectId);
        await conn.any(sql`analyze table_of_contents_items, access_control_lists, data_layers, data_sources`);

        const allTocIds = [
          ...(await conn.anyFirst<number>(
            sql`select id from table_of_contents_items where project_id = ${projectId} and is_draft = false`
          )),
        ];
        expect(allTocIds).toHaveLength(770);

        // Verify _session_on_toc_item_acl generic plan does NOT Seq Scan access_control_lists
        await conn.any(sql`set local plan_cache_mode = force_generic_plan`);
        await conn.any(
          sql`prepare test_acl_generic_plan(ltree) as
            select not exists (
              select 1
              from generate_series(1, nlevel($1)) as lvl
              join table_of_contents_items anc
                on anc.path = subpath($1, 0, lvl)
               and anc.is_draft = false
              join access_control_lists acl
                on acl.table_of_contents_item_id = anc.id
              where acl.type <> 'public'
                and not coalesce(session_on_acl(acl.id), false)
            )`
        );
        const explainJson = await conn.oneFirst<any>(
          sql`explain (format json) execute test_acl_generic_plan('sample.path'::ltree)`
        );
        await conn.any(sql`deallocate test_acl_generic_plan`);
        expect(
          planContainsSeqScanOn(explainJson[0]?.Plan, "access_control_lists")
        ).toBe(false);
        await conn.any(sql`reset plan_cache_mode`);

        // 1. All-public 770-item project as anonymous user
        await createSession(conn);

        const tocRun = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select t.id from projects p,
              lateral projects_table_of_contents_items(p) t
              where p.id = ${projectId}`
          )
        );
        expect(tocRun.result).toHaveLength(770);
        expect(tocRun.ms).toBeLessThan(LARGE_PROJECT_TOC_BUDGET_MS);

        const layersRun = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array(allTocIds, "int4")}) dl
              where p.id = ${projectId}`
          )
        );
        expect(layersRun.result).toHaveLength(681);
        expect(layersRun.ms).toBeLessThan(LARGE_PROJECT_LAYERS_BUDGET_MS);

        const sourcesRun = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select ds.id from projects p,
              lateral projects_data_sources_for_items(p, ${sql.array(allTocIds, "int4")}) ds
              where p.id = ${projectId}`
          )
        );
        expect(sourcesRun.result).toHaveLength(534);
        expect(sourcesRun.ms).toBeLessThan(LARGE_PROJECT_SOURCES_BUDGET_MS);

        // 2. Verify Esri vs non-Esri subsets are both fast (issue is not Esri-specific)
        const esriIds = [
          ...(await conn.anyFirst<number>(
            sql`select t.id
              from table_of_contents_items t
              join data_layers dl on dl.id = t.data_layer_id
              join data_sources ds on ds.id = dl.data_source_id
              where t.project_id = ${projectId}
                and t.is_draft = false
                and ds.type::text like 'arcgis%'
              limit 100`
          )),
        ];
        const nonEsriIds = [
          ...(await conn.anyFirst<number>(
            sql`select t.id
              from table_of_contents_items t
              join data_layers dl on dl.id = t.data_layer_id
              join data_sources ds on ds.id = dl.data_source_id
              where t.project_id = ${projectId}
                and t.is_draft = false
                and ds.type::text not like 'arcgis%'
              limit 100`
          )),
        ];
        expect(esriIds).toHaveLength(100);
        expect(nonEsriIds).toHaveLength(100);

        const esriRun = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array(esriIds, "int4")}) dl
              where p.id = ${projectId}`
          )
        );
        const nonEsriRun = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array(nonEsriIds, "int4")}) dl
              where p.id = ${projectId}`
          )
        );
        expect(esriRun.result).toHaveLength(100);
        expect(nonEsriRun.result).toHaveLength(100);
        expect(esriRun.ms).toBeLessThan(LARGE_PROJECT_LAYERS_BUDGET_MS);
        expect(nonEsriRun.ms).toBeLessThan(LARGE_PROJECT_LAYERS_BUDGET_MS);

        // 3. Now add restricted folders (admins_only + group) and 50 restricted layers,
        //    and confirm both anon and group member stay fast and exact.
        await clearSession(conn);
        await createSession(conn, adminId, true, false, projectId);
        const groupId = await createGroup(conn, projectId, "Team", [memberId]);
        await clearSession(conn);

        await conn.any(
          sql`update access_control_lists acl
            set type = 'admins_only'
            from table_of_contents_items t
            where acl.table_of_contents_item_id = t.id
              and t.project_id = ${projectId}
              and t.stable_id in (${`lgf_${projectId}_1`}, ${`lgf_${projectId}_2`})`
        );
        await conn.any(
          sql`update access_control_lists acl
            set type = 'group'
            from table_of_contents_items t
            where acl.table_of_contents_item_id = t.id
              and t.project_id = ${projectId}
              and (
                t.stable_id in (${`lgf_${projectId}_3`}, ${`lgf_${projectId}_4`})
                or (t.is_folder = false and t.sort_index <= 50)
              )`
        );
        await conn.any(
          sql`insert into access_control_list_groups (access_control_list_id, group_id)
            select acl.id, ${groupId}
            from access_control_lists acl
            where acl.project_id = ${projectId} and acl.type = 'group'`
        );

        await createSession(conn);
        const restrictedAnonLayers = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array(allTocIds, "int4")}) dl
              where p.id = ${projectId}`
          )
        );
        expect(restrictedAnonLayers.result.length).toBeLessThan(681);
        expect(restrictedAnonLayers.result.length).toBeGreaterThan(300);
        expect(restrictedAnonLayers.ms).toBeLessThan(
          LARGE_PROJECT_LAYERS_BUDGET_MS
        );

        await clearSession(conn);
        await createSession(conn, memberId, true, false, projectId);
        const restrictedMemberLayers = await timeMs(() =>
          conn.anyFirst<number>(
            sql`select dl.id from projects p,
              lateral projects_data_layers_for_items(p, ${sql.array(allTocIds, "int4")}) dl
              where p.id = ${projectId}`
          )
        );
        expect(restrictedMemberLayers.result.length).toBeGreaterThan(
          restrictedAnonLayers.result.length
        );
        expect(restrictedMemberLayers.result.length).toBeLessThan(681);
        expect(restrictedMemberLayers.ms).toBeLessThan(
          LARGE_PROJECT_LAYERS_BUDGET_MS
        );
      }
    );
  });
});
