/// <reference types="jest" />
import { sql } from "slonik";
import { createPool } from "./pool";
import { createProject, createSession, createUser } from "./helpers";

const pool = createPool("test");

async function setupGeographyAndSketchClass(
  conn: Parameters<Parameters<typeof pool.transaction>[0]>[0]
) {
  const adminId = await createUser(conn);
  const projectId = await createProject(conn, adminId);
  await createSession(conn, adminId, true, false, projectId);
  const geographyId = await conn.oneFirst<number>(
    sql`insert into project_geography (project_id, name)
        values (${projectId}, 'Study Area')
        returning id`
  );
  const sketchClass = await conn.one<{
    id: number;
    name: string;
  }>(
    sql`insert into sketch_classes (
          mapbox_gl_style, project_id, name, geometry_type,
          is_geography_clipping_enabled, preview_new_reports
        ) values (
          '[]'::jsonb, ${projectId}, 'Draft Zone', 'POLYGON',
          true, false
        )
        returning id, name`
  );
  await conn.any(sql`set role postgres`);
  await conn.any(
    sql`insert into sketch_class_geographies (sketch_class_id, geography_id)
        values (${sketchClass.id}, ${geographyId})`
  );
  await createSession(conn, adminId, true, false, projectId);
  return { adminId, projectId, geographyId, sketchClass };
}

describe("deleting a geography after a sketch class stops using it", () => {
  test("lists only sketch classes that currently clip or preview with the geography", async () => {
    await pool.transaction(async (conn) => {
      const { geographyId, sketchClass } = await setupGeographyAndSketchClass(
        conn
      );

      expect(
        await conn.any(
          sql`select id, name from project_geography_sketch_classes(
                (select g from project_geography g where g.id = ${geographyId})
              )`
        )
      ).toEqual([{ id: sketchClass.id, name: sketchClass.name }]);

      await conn.any(sql`set role postgres`);
      await conn.any(
        sql`update sketch_classes
            set is_geography_clipping_enabled = false,
                preview_new_reports = false
            where id = ${sketchClass.id}`
      );

      expect(
        await conn.any(
          sql`select id from project_geography_sketch_classes(
                (select g from project_geography g where g.id = ${geographyId})
              )`
        )
      ).toEqual([]);

      await conn.any(
        sql`update sketch_classes
            set preview_new_reports = true
            where id = ${sketchClass.id}`
      );

      expect(
        await conn.any(
          sql`select id from project_geography_sketch_classes(
                (select g from project_geography g where g.id = ${geographyId})
              )`
        )
      ).toEqual([{ id: sketchClass.id }]);

      await conn.any(sql`ROLLBACK`);
    });
  });

  test("deletes the geography and leftover join rows once no sketch class currently uses it", async () => {
    await pool.transaction(async (conn) => {
      const { adminId, projectId, geographyId, sketchClass } =
        await setupGeographyAndSketchClass(conn);

      await conn.any(sql`set role postgres`);
      await conn.any(
        sql`update sketch_classes
            set is_geography_clipping_enabled = false,
                preview_new_reports = false
            where id = ${sketchClass.id}`
      );
      expect(
        await conn.oneFirst(
          sql`select count(*)::int from sketch_class_geographies
              where geography_id = ${geographyId}`
        )
      ).toBe(1);

      await createSession(conn, adminId, true, false, projectId);
      await conn.any(
        sql`delete from project_geography where id = ${geographyId}`
      );

      await conn.any(sql`set role postgres`);
      expect(
        await conn.oneFirst(
          sql`select count(*)::int from project_geography where id = ${geographyId}`
        )
      ).toBe(0);
      expect(
        await conn.oneFirst(
          sql`select count(*)::int from sketch_class_geographies
              where geography_id = ${geographyId}`
        )
      ).toBe(0);

      await conn.any(sql`ROLLBACK`);
    });
  });

  test("still refuses to delete a geography a sketch class currently uses", async () => {
    await pool.transaction(async (conn) => {
      const { adminId, projectId, geographyId } =
        await setupGeographyAndSketchClass(conn);

      await conn.any(sql`savepoint before_active_delete`);
      await expect(
        conn.any(sql`delete from project_geography where id = ${geographyId}`)
      ).rejects.toThrow(/sketch_class_geographies_geography_id_fkey/);
      await conn.any(sql`rollback to savepoint before_active_delete`);

      await conn.any(sql`set role postgres`);
      await conn.any(
        sql`update sketch_classes
            set is_geography_clipping_enabled = false,
                preview_new_reports = true
            where project_id = ${projectId}`
      );
      await createSession(conn, adminId, true, false, projectId);
      await conn.any(sql`savepoint before_preview_delete`);
      await expect(
        conn.any(sql`delete from project_geography where id = ${geographyId}`)
      ).rejects.toThrow(/sketch_class_geographies_geography_id_fkey/);
      await conn.any(sql`rollback to savepoint before_preview_delete`);

      await conn.any(sql`ROLLBACK`);
    });
  });
});
