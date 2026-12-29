import fs from "fs";
import path from "path";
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

describe("projects_most_used_layers", () => {
  test("returns hosted layers for 24hrs, 7-days, and longer periods from matching request buckets", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await conn.any(sql`set role postgres`);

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
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, data_layer_id, stable_id
          ) values (
            ${projectId}, 'Reef Habitat', false, ${layerId}, ${stable()}
          )
        `);

        await conn.any(sql`
          insert into data_source_requests (
            project_id, data_source_id, timestamp, interval, count
          ) values
            (${projectId}, ${sourceId}, now() - interval '2 hours', interval '15 minutes', 11),
            (${projectId}, ${sourceId}, now() - interval '2 days', interval '1 hour', 22),
            (${projectId}, ${sourceId}, now() - interval '10 days', interval '1 day', 33)
        `);

        await createSession(conn, adminId, true, false, projectId);

        const periods = [
          "24hrs",
          "7-days",
          "30-days",
          "6-months",
          "1-year",
          "all-time",
        ] as const;
        const expectedTotals: Record<(typeof periods)[number], number> = {
          "24hrs": 11,
          "7-days": 22,
          "30-days": 33,
          "6-months": 33,
          "1-year": 33,
          "all-time": 33,
        };

        for (const period of periods) {
          const rows = await conn.any(sql`
            select
              item.title,
              table_of_contents_items_total_requests(item, ${period}::activity_stats_period) as total_requests
            from projects p
            join lateral projects_most_used_layers(p, ${period}::activity_stats_period) item on true
            where p.id = ${projectId}
          `);
          expect(rows.map((row) => row.title)).toEqual(["Reef Habitat"]);
          expect(Number(rows[0].total_requests)).toBe(expectedTotals[period]);
        }
      },
    );
  });

  test("24hrs and 7-days stay empty when only daily request buckets exist", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await conn.any(sql`set role postgres`);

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
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, data_layer_id, stable_id
          ) values (
            ${projectId}, 'Reef Habitat', false, ${layerId}, ${stable()}
          )
        `);
        await conn.any(sql`
          insert into data_source_requests (
            project_id, data_source_id, timestamp, interval, count
          ) values
            (${projectId}, ${sourceId}, now() - interval '10 days', interval '1 day', 33)
        `);

        await createSession(conn, adminId, true, false, projectId);

        const shortPeriodCounts = await conn.one(sql`
          select
            (select count(*) from projects p join lateral projects_most_used_layers(p, '24hrs') item on true where p.id = ${projectId}) as last_day,
            (select count(*) from projects p join lateral projects_most_used_layers(p, '7-days') item on true where p.id = ${projectId}) as last_week,
            (select count(*) from projects p join lateral projects_most_used_layers(p, '30-days') item on true where p.id = ${projectId}) as last_month
        `);
        expect(Number(shortPeriodCounts.last_day)).toBe(0);
        expect(Number(shortPeriodCounts.last_week)).toBe(0);
        expect(Number(shortPeriodCounts.last_month)).toBe(1);
      },
    );
  });
});

describe("data source request collection crontab", () => {
  test("production worker still schedules hosted-layer request collection and rollup", () => {
    const serverSrc = fs.readFileSync(
      path.join(__dirname, "../src/server.ts"),
      "utf8",
    );
    expect(serverSrc).toContain("identifyProjectsWithDataRequests");
    expect(serverSrc).toContain("rollupDataSourceRequests");
  });
});
