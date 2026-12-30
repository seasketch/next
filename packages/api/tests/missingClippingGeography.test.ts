/// <reference types="jest" />
import { sql } from "slonik";
import { PoolClient } from "pg";
import { createPool } from "./pool";
import { asPg, createSession, projectTransaction } from "./helpers";
import {
  ensureSketchFragments,
  MISSING_CLIPPING_GEOGRAPHY_MESSAGE,
} from "../src/sketches";

const pool = createPool("test");

const polygon = JSON.stringify({
  type: "Polygon",
  coordinates: [
    [
      [-119.68574523925781, 34.39246231021496],
      [-119.73896026611328, 34.37772911466851],
      [-119.69158172607422, 34.345987273972916],
      [-119.6586227416992, 34.36781108107208],
      [-119.68574523925781, 34.39246231021496],
    ],
  ],
});

describe("missing clipping geography", () => {
  test("ensureSketchFragments tells the admin when clipping is enabled but no geography is assigned", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, userIds) => {
        await createSession(conn, adminId, true, false, projectId);
        const polygonClassId = (await conn.oneFirst(
          sql`insert into sketch_classes (mapbox_gl_style, project_id, name, geometry_type, is_geography_clipping_enabled)
              values ('[]'::jsonb, ${projectId}, 'Poly', 'POLYGON', true)
              returning id`
        )) as number;
        await conn.oneFirst(
          sql`insert into project_geography (project_id, name) values (${projectId}, 'EEZ') returning id`
        );

        await createSession(conn, userIds[0], true, false, projectId);
        const sketchId = (await conn.oneFirst(
          sql`insert into sketches (user_id, sketch_class_id, name, user_geom, geom)
              values (${userIds[0]}, ${polygonClassId}, 'my shape', st_geomfromgeojson(${polygon}), st_geomfromgeojson(${polygon}))
              returning id`
        )) as number;

        await expect(
          ensureSketchFragments(
            sketchId,
            projectId,
            asPg(conn) as unknown as PoolClient,
            { skipSketchRlsCheck: true }
          )
        ).rejects.toThrow(MISSING_CLIPPING_GEOGRAPHY_MESSAGE);
      }
    );
  });

  test("ensureSketchFragments still skips clipping for legacy polygon classes", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, userIds) => {
        await createSession(conn, adminId, true, false, projectId);
        const polygonClassId = (await conn.oneFirst(
          sql`insert into sketch_classes (mapbox_gl_style, project_id, name, geometry_type, is_geography_clipping_enabled)
              values ('[]'::jsonb, ${projectId}, 'Poly', 'POLYGON', false)
              returning id`
        )) as number;

        await createSession(conn, userIds[0], true, false, projectId);
        const sketchId = (await conn.oneFirst(
          sql`insert into sketches (user_id, sketch_class_id, name, user_geom, geom)
              values (${userIds[0]}, ${polygonClassId}, 'my shape', st_geomfromgeojson(${polygon}), st_geomfromgeojson(${polygon}))
              returning id`
        )) as number;

        await expect(
          ensureSketchFragments(
            sketchId,
            projectId,
            asPg(conn) as unknown as PoolClient,
            { skipSketchRlsCheck: true }
          )
        ).resolves.toEqual([]);
      }
    );
  });
});
