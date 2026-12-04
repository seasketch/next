import { sql } from "slonik";
import { createPool } from "./pool";
import { createSession, projectTransaction } from "./helpers";
// @ts-ignore
import nanoid from "nanoid";

const stable = nanoid.customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz",
  12,
);

const pool = createPool("test");

describe("project activity uploads_storage_used matches data hosting quota", () => {
  test("does not double-count data_upload_outputs copied on publish and matches data hosting quota", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await createSession(conn, adminId, true, false, projectId);

        const sourceId = Number(
          await conn.oneFirst(sql`
            insert into data_sources (project_id, type, import_type, url)
            values (${projectId}, 'seasketch-mvt', 'upload', 'https://uploads.example.test/tiles/{z}/{x}/{y}.pbf')
            returning id
          `),
        );
        const layerId = Number(
          await conn.oneFirst(sql`
            insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
            values (${projectId}, ${sourceId}, 'reef', ${sql.json([])})
            returning id
          `),
        );
        const stableId = stable();
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, data_layer_id, stable_id
          ) values (
            ${projectId}, 'Reef Habitat', false, ${layerId}, ${stableId}
          )
        `);

        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          insert into data_upload_outputs (
            data_source_id, project_id, type, url, remote, filename, size, is_original
          ) values
            (${sourceId}, ${projectId}, 'GeoJSON', 'https://uploads.example.test/reef.geojson', 'r2://bucket/reef.geojson', 'reef.geojson', 1000000, true),
            (${sourceId}, ${projectId}, 'PMTiles', 'https://uploads.example.test/reef.pmtiles', 'r2://bucket/reef.pmtiles', 'reef.pmtiles', 2500000, false)
        `);

        await createSession(conn, adminId, true, false, projectId);

        const beforePublish = await conn.one(sql`
          select
            (projects_activity(p, '7-days')).uploads_storage_used as activity_bytes,
            projects_data_hosting_quota_used(p) as quota_bytes
          from projects p
          where p.id = ${projectId}
        `);
        expect(Number(beforePublish.activity_bytes)).toBe(3500000);
        expect(Number(beforePublish.quota_bytes)).toBe(3500000);

        // Publish the layer; _publish_copy_data_source copies data_upload_outputs rows
        // onto the published data_source with the same project_id and size.
        await conn.any(sql`
          select publish_table_of_contents_items(
            ${projectId},
            ${sql.array([stableId], "text")}
          )
        `);

        await conn.any(sql`set role postgres`);
        const rawOutputSum = Number(
          await conn.oneFirst(sql`
            select coalesce(sum(size), 0)
            from data_upload_outputs
            where project_id = ${projectId}
          `),
        );
        // Confirm publishing indeed created duplicate data_upload_outputs rows.
        expect(rawOutputSum).toBe(7000000);

        const recorded = await conn.one(sql`
          select uploads_storage_used
          from record_project_activity(${projectId})
        `);
        expect(Number(recorded.uploads_storage_used)).toBe(3500000);

        await createSession(conn, adminId, true, false, projectId);
        const afterPublish = await conn.one(sql`
          select
            (projects_activity(p, '7-days')).uploads_storage_used as activity_bytes,
            projects_data_hosting_quota_used(p) as quota_bytes
          from projects p
          where p.id = ${projectId}
        `);
        expect(Number(afterPublish.activity_bytes)).toBe(3500000);
        expect(Number(afterPublish.quota_bytes)).toBe(3500000);

        // Archived data sources owned by the project are included in both metrics.
        await conn.any(sql`set role postgres`);
        const archivedSourceId = Number(
          await conn.oneFirst(sql`
            insert into data_sources (project_id, type, import_type, url)
            values (${projectId}, 'seasketch-mvt', 'upload', 'https://uploads.example.test/old/{z}/{x}/{y}.pbf')
            returning id
          `),
        );
        await conn.any(sql`
          insert into archived_data_sources (data_source_id, data_layer_id, version, project_id)
          values (${archivedSourceId}, ${layerId}, 1, ${projectId})
        `);
        await conn.any(sql`
          insert into data_upload_outputs (
            data_source_id, project_id, type, url, remote, filename, size, is_original
          ) values (
            ${archivedSourceId}, ${projectId}, 'PMTiles', 'https://uploads.example.test/old.pmtiles', 'r2://bucket/old.pmtiles', 'old.pmtiles', 500000, false
          )
        `);

        // A draft layer referencing another project's data source (e.g. Data Library)
        // must not count against either storage metric.
        const otherProjectId = Number(
          await conn.oneFirst(sql`
            insert into projects (name, slug, access_control, support_email, creator_id)
            values ('Other Project', ${"other-" + stable()}, 'public', 'other@example.test', ${adminId})
            returning id
          `),
        );
        const sharedSourceId = Number(
          await conn.oneFirst(sql`
            insert into data_sources (project_id, type, import_type, url)
            values (${otherProjectId}, 'seasketch-mvt', 'upload', 'https://uploads.example.test/lib/{z}/{x}/{y}.pbf')
            returning id
          `),
        );
        await conn.any(sql`
          insert into data_upload_outputs (
            data_source_id, project_id, type, url, remote, filename, size, is_original
          ) values (
            ${sharedSourceId}, ${otherProjectId}, 'PMTiles', 'https://uploads.example.test/lib.pmtiles', 'r2://bucket/lib.pmtiles', 'lib.pmtiles', 9000000, false
          )
        `);
        const sharedLayerId = Number(
          await conn.oneFirst(sql`
            insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
            values (${projectId}, ${sharedSourceId}, 'lib', ${sql.json([])})
            returning id
          `),
        );
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, data_layer_id, stable_id
          ) values (
            ${projectId}, 'Library Layer', false, ${sharedLayerId}, ${stable()}
          )
        `);

        await createSession(conn, adminId, true, false, projectId);
        const withArchivedAndShared = await conn.one(sql`
          select
            (projects_activity(p, '7-days')).uploads_storage_used as activity_bytes,
            projects_data_hosting_quota_used(p) as quota_bytes
          from projects p
          where p.id = ${projectId}
        `);
        expect(Number(withArchivedAndShared.activity_bytes)).toBe(4000000);
        expect(Number(withArchivedAndShared.quota_bytes)).toBe(4000000);

        // When storage exceeds the project quota, quota_used caps at the quota while
        // uploads_storage_used reports the true uncapped total.
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update projects set data_hosting_quota = 2000000 where id = ${projectId}
        `);
        await createSession(conn, adminId, true, false, projectId);
        const overQuota = await conn.one(sql`
          select
            (projects_activity(p, '7-days')).uploads_storage_used as activity_bytes,
            projects_data_hosting_quota_used(p) as quota_bytes
          from projects p
          where p.id = ${projectId}
        `);
        expect(Number(overQuota.activity_bytes)).toBe(4000000);
        expect(Number(overQuota.quota_bytes)).toBe(2000000);
      },
    );
  });
});
