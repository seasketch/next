/// <reference types="jest" />
import { sql, DatabaseTransactionConnectionType } from "slonik";
import { createPool, createPgPool, DATABASE_URL } from "./pool";
import {
  clearSession,
  createGroup,
  createProject,
  createSession,
  projectTransaction,
  addGroupToAcl,
} from "./helpers";
import { createPostGraphileSchema } from "postgraphile";
import { graphql } from "graphql";
import PgSimplifyInflectorPlugin from "@graphile-contrib/pg-simplify-inflector";
import TemporalPlugin from "../src/plugins/temporalPlugin";
import ReportsPlugin from "../src/plugins/reportsPlugin";
// @ts-ignore
import nanoid from "nanoid";

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
const id = nanoid.customAlphabet(alphabet, 9);

const pool = createPool("test");

const SAMPLE_GEOSTATS = {
  layerCount: 1,
  layers: [
    {
      layer: "layer",
      count: 10,
      geometry: "Polygon",
      attributeCount: 1,
      attributes: [
        {
          attribute: "name",
          count: 10,
          type: "string",
          values: { A: 5, B: 5 },
          min: undefined,
          max: undefined,
        },
      ],
    },
  ],
};

async function createPreprocessedLayer(
  conn: DatabaseTransactionConnectionType,
  projectId: number,
  title: string,
  parentStableId?: string
) {
  const key = id();
  const sourceUrl = `https://uploads.example.test/subdivided/${key}.fgb`;
  const sourceId = (await conn.oneFirst(
    sql`insert into data_sources (project_id, type, url, import_type, byte_length, geostats)
        values (${projectId}, 'seasketch-vector', ${`https://uploads.example.test/${key}.geojson.json`}, 'upload', 12, ${sql.json(
      SAMPLE_GEOSTATS
    )})
        returning id`
  )) as number;
  const jobKey = (await conn.oneFirst(
    sql`insert into source_processing_jobs (data_source_id, project_id, state)
        values (${sourceId}, ${projectId}, 'complete')
        returning job_key`
  )) as string;
  const outputId = (await conn.oneFirst(
    sql`insert into data_upload_outputs (
          data_source_id, project_id, type, url, remote, size, filename, source_processing_job_key
        ) values (
          ${sourceId}, ${projectId}, 'ReportingFlatgeobufV1',
          ${sourceUrl},
          ${`r2://bucket/subdivided/${key}.fgb`}, 1234, ${`${key}.fgb`}, ${jobKey}
        )
        returning id`
  )) as number;
  const layerId = (await conn.oneFirst(
    sql`insert into data_layers (project_id, data_source_id, mapbox_gl_styles)
        values (${projectId}, ${sourceId}, '[{"type": "fill"}]'::jsonb)
        returning id`
  )) as number;
  const stableId = id();
  const tocId = (await conn.oneFirst(
    sql`insert into table_of_contents_items (project_id, title, is_folder, data_layer_id, stable_id, parent_stable_id)
        values (${projectId}, ${title}, false, ${layerId}, ${stableId}, ${
      parentStableId ?? null
    })
        returning id`
  )) as number;
  return { sourceId, jobKey, outputId, layerId, stableId, tocId, sourceUrl };
}

async function createFolder(
  conn: DatabaseTransactionConnectionType,
  projectId: number,
  title: string
) {
  const stableId = id();
  const tocId = (await conn.oneFirst(
    sql`insert into table_of_contents_items (project_id, title, is_folder, stable_id)
        values (${projectId}, ${title}, true, ${stableId})
        returning id`
  )) as number;
  return { tocId, stableId };
}

function overlapCard(stableId: string) {
  return {
    type: "doc",
    content: [
      {
        type: "reportTitle",
        content: [{ type: "text", text: "Test Card" }],
      },
      {
        type: "blockMetric",
        attrs: {
          type: "OverlappingAreasTable",
          metrics: [
            { type: "overlay_area", subjectType: "fragments", stableId },
            { type: "overlay_area", subjectType: "geographies", stableId },
          ],
          componentSettings: {},
        },
      },
    ],
  };
}

async function createAndPublishReport(
  conn: DatabaseTransactionConnectionType,
  projectId: number,
  adminId: number,
  stableIds: string[]
) {
  await createSession(conn, adminId, true, false, projectId);
  await conn.any(sql`select publish_table_of_contents(${projectId})`);
  await clearSession(conn);

  const sketchClassId = (await conn.oneFirst(
    sql`insert into sketch_classes (project_id, name, geometry_type)
        values (${projectId}, ${`Class ${id()}`}, 'COLLECTION')
        returning id`
  )) as number;
  const draftReportId = (await conn.oneFirst(
    sql`insert into reports (project_id, sketch_class_id, title)
        values (${projectId}, ${sketchClassId}, 'Report')
        returning id`
  )) as number;
  const tabId = (await conn.oneFirst(
    sql`insert into report_tabs (report_id, title, position)
        values (${draftReportId}, 'Tab', 0)
        returning id`
  )) as number;
  for (let i = 0; i < stableIds.length; i++) {
    await conn.any(
      sql`insert into report_cards (report_tab_id, position, body)
          values (${tabId}, ${i}, ${sql.json(overlapCard(stableIds[i]))})`
    );
  }
  await conn.any(
    sql`insert into sketch_class_reports (sketch_class_id, draft_report_id, is_primary)
        values (${sketchClassId}, ${draftReportId}, true)`
  );
  await createSession(conn, adminId, true, false, projectId);
  await conn.any(sql`select publish_report(${draftReportId})`);
  await clearSession(conn);
  const publishedReportId = (await conn.oneFirst(
    sql`select id from reports where draft_id = ${draftReportId} order by version desc limit 1`
  )) as number;
  return { draftReportId, publishedReportId };
}

describe("report overlay source helpers bypass TOC ACLs safely", () => {
  test("non-admin and anon users on a public project can resolve published report overlay sources inside admins_only and group folders", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [userA]) => {
        await clearSession(conn);

        const adminFolder = await createFolder(conn, projectId, "Admin");
        await conn.any(
          sql`update access_control_lists set type = 'admins_only' where table_of_contents_item_id = ${adminFolder.tocId}`
        );
        const depthClasses = await createPreprocessedLayer(
          conn,
          projectId,
          "Depth Classes",
          adminFolder.stableId
        );

        const groupId = await createGroup(conn, projectId, "Restricted Group");
        const groupFolder = await createFolder(conn, projectId, "Private");
        const groupAclId = (await conn.oneFirst(
          sql`update access_control_lists set type = 'group'
              where table_of_contents_item_id = ${groupFolder.tocId}
              returning id`
        )) as number;
        await createSession(conn, adminId, true, false, projectId);
        await addGroupToAcl(conn, groupAclId, groupId);
        await clearSession(conn);
        const seabirds = await createPreprocessedLayer(
          conn,
          projectId,
          "Seabirds",
          groupFolder.stableId
        );

        const publicLayer = await createPreprocessedLayer(
          conn,
          projectId,
          "Public Habitat"
        );

        await createAndPublishReport(conn, projectId, adminId, [
          depthClasses.stableId,
          seabirds.stableId,
          publicLayer.stableId,
        ]);

        const stableIds = [
          depthClasses.stableId,
          seabirds.stableId,
          publicLayer.stableId,
        ];

        // Verify anon cannot see the restricted layers directly via TOC RLS
        await createSession(conn);
        const directToc = await conn.any(
          sql`select stable_id from table_of_contents_items
              where project_id = ${projectId} and is_draft = false and stable_id = any(${sql.array(
            stableIds,
            "text"
          )})`
        );
        expect(directToc.map((r) => r.stable_id)).toEqual([
          publicLayer.stableId,
        ]);

        // Anon CAN resolve all 3 published overlay sources, TOC items, and reporting outputs via report helpers
        const anonSources = await conn.any<{
          stable_id: string;
          table_of_contents_item_id: number;
          output_id: number;
          source_url: string;
        }>(
          sql`select stable_id, table_of_contents_item_id, output_id, source_url
              from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            stableIds,
            "text"
          )}, false)`
        );
        expect(anonSources.map((r) => r.stable_id).sort()).toEqual(
          [...stableIds].sort()
        );
        for (const row of anonSources) {
          const tocRow = await conn.maybeOne<{ id: number; title: string }>(
            sql`select id, title from report_overlay_table_of_contents_item(${projectId}, ${row.table_of_contents_item_id}, false)`
          );
          expect(tocRow?.id).toBe(row.table_of_contents_item_id);
          const outputRow = await conn.maybeOne<{ id: number; url: string }>(
            sql`select id, url from report_overlay_data_upload_output(${projectId}, ${row.table_of_contents_item_id}, ${row.output_id}, false)`
          );
          expect(outputRow?.id).toBe(row.output_id);
          expect(outputRow?.url).toBe(row.source_url);
        }

        // Signed-in non-admin user (not in Restricted Group) gets the exact same published rows
        await createSession(conn, userA, true, false, projectId);
        const userSources = await conn.any<{ stable_id: string }>(
          sql`select stable_id
              from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            stableIds,
            "text"
          )}, false)`
        );
        expect(userSources.map((r) => r.stable_id).sort()).toEqual(
          [...stableIds].sort()
        );

        // Non-admin user MUST NOT bypass RLS for draft (is_draft = true) items
        const nonAdminDraftSources = await conn.any(
          sql`select stable_id
              from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            stableIds,
            "text"
          )}, true)`
        );
        expect(nonAdminDraftSources).toHaveLength(0);

        const nonAdminDraftToc = await conn.any(
          sql`select id from report_overlay_table_of_contents_item(${projectId}, ${depthClasses.tocId}, true)`
        );
        expect(nonAdminDraftToc).toHaveLength(0);

        // Admin CAN resolve both published and draft items
        await createSession(conn, adminId, true, false, projectId);
        const adminDraftSources = await conn.any<{ stable_id: string }>(
          sql`select stable_id
              from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            stableIds,
            "text"
          )}, true)`
        );
        expect(adminDraftSources.map((r) => r.stable_id).sort()).toEqual(
          [...stableIds].sort()
        );
      }
    );
  });

  test("unapproved users on invite_only projects and cross-project callers cannot read overlay sources", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId, [unapprovedUser, approvedUser]) => {
        await clearSession(conn);
        const otherProjectId = await createProject(
          conn,
          unapprovedUser,
          "public"
        );

        const adminFolder = await createFolder(conn, projectId, "Admin");
        await conn.any(
          sql`update access_control_lists set type = 'admins_only' where table_of_contents_item_id = ${adminFolder.tocId}`
        );
        const layer = await createPreprocessedLayer(
          conn,
          projectId,
          "Secret Reporting Layer",
          adminFolder.stableId
        );
        await createAndPublishReport(conn, projectId, adminId, [
          layer.stableId,
        ]);

        const publishedTocId = (await conn.oneFirst(
          sql`select id from table_of_contents_items
              where project_id = ${projectId} and stable_id = ${layer.stableId} and is_draft = false`
        )) as number;

        // Ensure unapprovedUser is not approved and approvedUser is approved
        await clearSession(conn);
        await conn.any(
          sql`insert into project_participants (project_id, user_id, approved)
              values (${projectId}, ${unapprovedUser}, false)
              on conflict (project_id, user_id) do update set approved = false`
        );
        await conn.any(
          sql`insert into project_participants (project_id, user_id, approved)
              values (${projectId}, ${approvedUser}, true)
              on conflict (project_id, user_id) do update set approved = true`
        );

        // Unapproved user gets nothing
        await createSession(conn, unapprovedUser, true, false, projectId);
        expect(
          await conn.any(
            sql`select * from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
              [layer.stableId],
              "text"
            )}, false)`
          )
        ).toHaveLength(0);
        expect(
          await conn.any(
            sql`select * from report_overlay_table_of_contents_item(${projectId}, ${publishedTocId}, false)`
          )
        ).toHaveLength(0);

        // Cross-project id mismatch returns nothing even for an admin of another project
        expect(
          await conn.any(
            sql`select * from report_overlay_sources_by_stable_ids(${otherProjectId}, ${sql.array(
              [layer.stableId],
              "text"
            )}, false)`
          )
        ).toHaveLength(0);
        expect(
          await conn.any(
            sql`select * from report_overlay_table_of_contents_item(${otherProjectId}, ${publishedTocId}, false)`
          )
        ).toHaveLength(0);

        // Approved participant gets the published overlay source & TOC item,
        // marked access_restricted = true because the folder is admins_only
        await createSession(conn, approvedUser, true, false, projectId);
        const approvedRows = await conn.any<{
          stable_id: string;
          access_restricted: boolean;
        }>(
          sql`select stable_id, access_restricted from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            [layer.stableId],
            "text"
          )}, false)`
        );
        expect(approvedRows).toEqual([
          { stable_id: layer.stableId, access_restricted: true },
        ]);

        // Project admin gets access_restricted = false
        await createSession(conn, adminId, true, false, projectId);
        const adminRows = await conn.any<{
          stable_id: string;
          access_restricted: boolean;
        }>(
          sql`select stable_id, access_restricted from report_overlay_sources_by_stable_ids(${projectId}, ${sql.array(
            [layer.stableId],
            "text"
          )}, false)`
        );
        expect(adminRows).toEqual([
          { stable_id: layer.stableId, access_restricted: false },
        ]);
      }
    );
  });
});

describe("GraphQL Report.overlaySources end-to-end with restricted layers", () => {
  const pgPool = createPgPool("test");
  let schema: Awaited<ReturnType<typeof createPostGraphileSchema>>;

  beforeAll(async () => {
    await pgPool.query(`grant connect on database test to graphile`);
    const graphileUrl = (DATABASE_URL + "test").replace(
      "://postgres:",
      "://graphile:"
    );
    schema = await createPostGraphileSchema(graphileUrl, "public", {
      appendPlugins: [PgSimplifyInflectorPlugin, TemporalPlugin, ReportsPlugin],
      dynamicJson: true,
      ignoreRBAC: false,
      ignoreIndexes: false,
      hideIndexWarnings: true,
      setofFunctionsContainNulls: false,
      graphileBuildOptions: {
        pgOmitListSuffix: true,
      },
    });
  });

  afterAll(async () => {
    await pgPool.end();
  });

  test("Report.overlaySources resolves tableOfContentsItem and output for non-admin and anon users", async () => {
    const client = await pgPool.connect();
    try {
      await client.query("BEGIN");

      // Create admin + non-admin user + public project
      const {
        rows: [{ id: adminId }],
      } = await client.query<{ id: number }>(
        `select get_or_create_user_by_sub($1, $2) as id`,
        [`test:gql-admin-${id()}`, `admin-${id()}@example.com`]
      );
      const {
        rows: [{ id: userId }],
      } = await client.query<{ id: number }>(
        `select get_or_create_user_by_sub($1, $2) as id`,
        [`test:gql-user-${id()}`, `user-${id()}@example.com`]
      );

      await client.query(`SET LOCAL ROLE seasketch_user`);
      await client.query(`SELECT set_config('session.user_id', $1, true)`, [
        String(adminId),
      ]);
      await client.query(
        `SELECT set_config('session.canonical_email', $1, true)`,
        [`admin-${adminId}@example.com`]
      );
      await client.query(
        `SELECT set_config('session.email_verified', 'true', true)`
      );
      const slug = `p${id().toLowerCase()}`;
      const {
        rows: [{ id: projectId }],
      } = await client.query<{ id: number }>(
        `select id from create_project($1, $2)`,
        [slug, slug]
      );
      await client.query(
        `update projects set access_control = 'public', is_listed = true where id = $1`,
        [projectId]
      );

      await client.query(`RESET ROLE`);
      await client.query(`SELECT set_config('session.user_id', '', true)`);

      // Create Admin-only folder and layer inside it
      const folderStableId = id();
      const {
        rows: [{ id: folderTocId }],
      } = await client.query<{ id: number }>(
        `insert into table_of_contents_items (project_id, title, is_folder, stable_id)
         values ($1, 'Admin', true, $2) returning id`,
        [projectId, folderStableId]
      );
      await client.query(
        `update access_control_lists set type = 'admins_only' where table_of_contents_item_id = $1`,
        [folderTocId]
      );

      const layerKey = id();
      const expectedUrl = `https://uploads.example.test/subdivided/${layerKey}.fgb`;
      const {
        rows: [{ id: sourceId }],
      } = await client.query<{ id: number }>(
        `insert into data_sources (project_id, type, url, import_type, byte_length, geostats)
         values ($1, 'seasketch-vector', $2, 'upload', 12, $3::jsonb) returning id`,
        [
          projectId,
          `https://uploads.example.test/${layerKey}.geojson.json`,
          JSON.stringify(SAMPLE_GEOSTATS),
        ]
      );
      const {
        rows: [{ job_key: jobKey }],
      } = await client.query<{ job_key: string }>(
        `insert into source_processing_jobs (data_source_id, project_id, state)
         values ($1, $2, 'complete') returning job_key`,
        [sourceId, projectId]
      );
      await client.query(
        `insert into data_upload_outputs (
           data_source_id, project_id, type, url, remote, size, filename, source_processing_job_key
         ) values ($1, $2, 'ReportingFlatgeobufV1', $3, $4, 4096, $5, $6)`,
        [
          sourceId,
          projectId,
          expectedUrl,
          `r2://bucket/subdivided/${layerKey}.fgb`,
          `${layerKey}.fgb`,
          jobKey,
        ]
      );
      const {
        rows: [{ id: layerId }],
      } = await client.query<{ id: number }>(
        `insert into data_layers (project_id, data_source_id, mapbox_gl_styles)
         values ($1, $2, '[{"type":"fill"}]'::jsonb) returning id`,
        [projectId, sourceId]
      );
      const layerStableId = id();
      await client.query(
        `insert into table_of_contents_items (project_id, title, is_folder, data_layer_id, stable_id, parent_stable_id)
         values ($1, 'Depth Classes', false, $2, $3, $4)`,
        [projectId, layerId, layerStableId, folderStableId]
      );

      // Publish TOC & report as admin
      await client.query(`SET LOCAL ROLE seasketch_user`);
      await client.query(`SELECT set_config('session.user_id', $1, true)`, [
        String(adminId),
      ]);
      await client.query(`select publish_table_of_contents($1)`, [projectId]);

      await client.query(`RESET ROLE`);
      await client.query(`SELECT set_config('session.user_id', '', true)`);

      const {
        rows: [{ id: sketchClassId }],
      } = await client.query<{ id: number }>(
        `insert into sketch_classes (project_id, name, geometry_type)
         values ($1, 'MPA', 'COLLECTION') returning id`,
        [projectId]
      );
      const {
        rows: [{ id: draftReportId }],
      } = await client.query<{ id: number }>(
        `insert into reports (project_id, sketch_class_id, title)
         values ($1, $2, 'Report') returning id`,
        [projectId, sketchClassId]
      );
      const {
        rows: [{ id: tabId }],
      } = await client.query<{ id: number }>(
        `insert into report_tabs (report_id, title, position)
         values ($1, 'Tab', 0) returning id`,
        [draftReportId]
      );
      await client.query(
        `insert into report_cards (report_tab_id, position, body)
         values ($1, 0, $2::jsonb)`,
        [tabId, JSON.stringify(overlapCard(layerStableId))]
      );
      await client.query(
        `insert into sketch_class_reports (sketch_class_id, draft_report_id, is_primary)
         values ($1, $2, true)`,
        [sketchClassId, draftReportId]
      );

      await client.query(`SET LOCAL ROLE seasketch_user`);
      await client.query(`SELECT set_config('session.user_id', $1, true)`, [
        String(adminId),
      ]);
      await client.query(`select publish_report($1)`, [draftReportId]);

      await client.query(`RESET ROLE`);
      await client.query(`SELECT set_config('session.user_id', '', true)`);
      const {
        rows: [{ id: publishedReportId }],
      } = await client.query<{ id: number }>(
        `select id from reports where draft_id = $1 order by version desc limit 1`,
        [draftReportId]
      );

      const query = `
        query ReportOverlaySourcesTest($reportId: Int!) {
          report(id: $reportId) {
            id
            overlaySources {
              tableOfContentsItemId
              stableId
              accessRestricted
              sourceUrl
              geostats
              mapboxGlStyles
              tableOfContentsItem {
                title
                stableId
              }
              sourceProcessingJob {
                jobKey
                state
              }
              output {
                url
                size
              }
            }
          }
        }
      `;

      // 1. Run as anonymous user
      await client.query(`SET LOCAL ROLE anon`);
      await client.query(`SELECT set_config('session.user_id', '', true)`);
      const anonResult = await graphql({
        schema,
        source: query,
        variableValues: { reportId: publishedReportId },
        contextValue: { pgClient: client },
      });
      expect(anonResult.errors).toBeUndefined();
      const anonSources = (anonResult.data as any)?.report?.overlaySources;
      expect(anonSources).toHaveLength(1);
      expect(anonSources[0]).toMatchObject({
        stableId: layerStableId,
        accessRestricted: true,
        sourceUrl: expectedUrl,
        tableOfContentsItem: {
          title: "Depth Classes",
          stableId: layerStableId,
        },
        sourceProcessingJob: {
          jobKey,
          state: "COMPLETE",
        },
        output: {
          url: expectedUrl,
          size: "4096",
        },
      });

      // 2. Run as signed-in non-admin user
      await client.query(`RESET ROLE`);
      await client.query(`SET LOCAL ROLE seasketch_user`);
      await client.query(`SELECT set_config('session.user_id', $1, true)`, [
        String(userId),
      ]);
      const userResult = await graphql({
        schema,
        source: query,
        variableValues: { reportId: publishedReportId },
        contextValue: { pgClient: client },
      });
      expect(userResult.errors).toBeUndefined();
      const userSources = (userResult.data as any)?.report?.overlaySources;
      expect(userSources).toHaveLength(1);
      expect(userSources[0].tableOfContentsItem.title).toBe("Depth Classes");
      expect(userSources[0].output.url).toBe(expectedUrl);
      expect(userSources[0].accessRestricted).toBe(true);

      // 3. Run as project admin -> accessRestricted is false
      await client.query(`RESET ROLE`);
      await client.query(`SET LOCAL ROLE seasketch_user`);
      await client.query(`SELECT set_config('session.user_id', $1, true)`, [
        String(adminId),
      ]);
      const adminResult = await graphql({
        schema,
        source: query,
        variableValues: { reportId: publishedReportId },
        contextValue: { pgClient: client },
      });
      expect(adminResult.errors).toBeUndefined();
      const adminSources = (adminResult.data as any)?.report?.overlaySources;
      expect(adminSources).toHaveLength(1);
      expect(adminSources[0].accessRestricted).toBe(false);

      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
