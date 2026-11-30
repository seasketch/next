import { sql } from "slonik";
import { createPool } from "./pool";
import {
  clearSession,
  createSession,
  createUser,
  projectTransaction,
} from "./helpers";

const pool = createPool("test");

const camera = { center: [0, 0], zoom: 4, bearing: 0, pitch: 0 };
const secret = "SECRET_SKETCH_GEOMETRY";

const style = {
  version: 8,
  layers: [
    { id: "basemap", source: "basemap", type: "raster" },
    { id: "overlay-a", source: "overlay-1", type: "fill" },
    { id: "sketch-9", source: "sketch-9", type: "fill" },
    { id: "gl-draw-line", source: "mapbox-gl-draw-cold", type: "line" },
    { id: "filter-layer-1", source: "filter-src", type: "line" },
    { id: "all-cells", source: "all-cells", type: "fill" },
  ],
  sources: {
    basemap: { type: "raster", tiles: ["https://example.com/b/{z}/{x}/{y}.png"] },
    "overlay-1": {
      type: "vector",
      tiles: ["https://example.com/o/{z}/{x}/{y}.pbf"],
    },
    "sketch-9": {
      type: "geojson",
      data: {
        type: "Feature",
        properties: { note: secret },
        geometry: { type: "Point", coordinates: [1, 2] },
      },
    },
    "mapbox-gl-draw-cold": {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    },
    "filter-src": {
      type: "vector",
      tiles: ["https://example.com/f/{z}/{x}/{y}.pbf"],
    },
    "all-cells": { type: "geojson", data: { type: "FeatureCollection", features: [] } },
  },
};

function callCreate(
  conn: any,
  slug: string,
  basemapId: number,
  layers: string[] = ["eez"],
) {
  return conn.one(sql`
    select id, kind::text, is_public, post_id, visible_sketches, visible_data_layers,
      screenshot_job_status::text, style, layer_names, sketch_names, user_id
    from create_map_view_bookmark(
      ${slug},
      ${sql.json(style)},
      ${sql.array(layers, "text")},
      ${basemapId},
      ${sql.json({})},
      ${sql.json(camera)},
      ${sql.array([1200, 800], "int4")},
      ${sql.json({ open: false, width: 0, isSmall: false })},
      'Ocean',
      ${sql.json({ eez: "Exclusive Economic Zone" })},
      'data:image/jpeg;base64,abc',
      ${sql.json({})}
    )`);
}

async function basemap(conn: any, projectId: number) {
  return Number(
    await conn.oneFirst(sql`
      insert into basemaps (project_id, name, type, url, thumbnail)
      values (
        ${projectId}, 'Ocean', 'MAPBOX',
        'mapbox://my-map/id', 'https://thumbnail.org/1.png'
      ) returning id`),
  );
}

describe("map view bookmarks", () => {
  test("a signed-in person gets a public map view with sketches removed", async () => {
    await projectTransaction(pool, "public", async (conn, projectId, adminId) => {
      await createSession(conn, adminId, true, false, projectId);
      const slug = (await conn.oneFirst(
        sql`select slug from projects where id = ${projectId}`,
      )) as string;
      const basemapId = await basemap(conn, projectId);

      const created = await callCreate(conn, slug, basemapId);
      expect(created.kind).toBe("map_view");
      expect(created.is_public).toBe(true);
      expect(created.post_id).toBeNull();
      expect(created.visible_sketches).toEqual([]);
      expect(created.sketch_names).toEqual({});
      expect(created.visible_data_layers).toEqual(["eez"]);
      expect(created.screenshot_job_status).toBe("queued");
      expect(created.user_id).toBe(adminId);
      const creator = await conn.one(sql`
        select fullname from map_bookmarks_creator(bookmark_by_id(${created.id}))
      `);
      expect(creator.fullname).toBeNull();
      expect(JSON.stringify(created.style)).not.toContain(secret);
      expect(created.style.layers.map((layer: { id: string }) => layer.id)).toEqual([
        "basemap",
        "overlay-a",
      ]);
      expect(Object.keys(created.style.sources).sort()).toEqual([
        "basemap",
        "overlay-1",
      ]);

      const again = await callCreate(conn, slug, basemapId, ["land"]);
      expect(again.id).not.toBe(created.id);
      expect(again.visible_data_layers).toEqual(["land"]);

      const loaded = await conn.oneFirst(sql`
        select (bookmark_by_id(${created.id})).kind::text`);
      expect(loaded).toBe("map_view");

      await conn.any(
        sql`update projects set name = ${"American Samoa"} where id = ${projectId}`,
      );
      const preview = await conn.oneFirst(sql`
        select bookmark_link_preview(${slug}, ${created.id})`);
      expect(preview).toMatchObject({
        title: "Map bookmark",
        description: "Exclusive Economic Zone on the American Samoa map.",
      });
    });
  });

  test("forum bookmarks stay forum rows, and people without access cannot create a map view", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId, [, member]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = await basemap(conn, projectId);
        const forum = await conn.one(sql`
          select kind::text
          from create_map_bookmark(
            ${slug},
            false,
            ${sql.json({})},
            ${sql.array([], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([800, 600], "int4")},
            ${sql.array([4], "int4")},
            null,
            'Ocean',
            ${sql.json({})},
            ${sql.json({ 4: "My plan" })},
            'data:image/jpeg;base64,abc'
          )`);
        expect(forum.kind).toBe("forum");

        const outsider = await createUser(conn);
        await createSession(conn, outsider, true, false, projectId);
        await conn.any(sql`savepoint denied`);
        await expect(callCreate(conn, slug, basemapId)).rejects.toThrow(
          /Permission denied/,
        );
        await conn.any(sql`rollback to savepoint denied`);

        await createSession(conn, member, true, false, projectId);
        const created = await callCreate(conn, slug, basemapId);
        expect(created.kind).toBe("map_view");

        await conn.any(sql`savepoint anon`);
        await createSession(conn);
        await expect(callCreate(conn, slug, basemapId)).rejects.toThrow(
          /permission denied/i,
        );
        await conn.any(sql`rollback to savepoint anon`);
      },
    );
  });

  test("a map view pasted into a post stays unattached, and a private topic title stays hidden", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId, [member]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = await basemap(conn, projectId);
        const mapView = await callCreate(conn, slug, basemapId);
        const forum = await conn.one(sql`
          select id
          from create_map_bookmark(
            ${slug},
            false,
            ${sql.json({})},
            ${sql.array([], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([800, 600], "int4")},
            ${sql.array([], "int4")},
            null,
            'Ocean',
            ${sql.json({})},
            ${sql.json({})},
            'data:image/jpeg;base64,abc'
          )`);

        await clearSession(conn);
        const forumId = await conn.oneFirst(
          sql`insert into forums (project_id, name) values (${projectId}, 'Forum') returning id`,
        );
        await conn.any(
          sql`update access_control_lists set type = 'admins_only' where forum_id_read = ${forumId}`,
        );
        await createSession(conn, adminId, true, false, projectId);
        const topicTitle = "Private planning notes";
        const topicId = await conn.oneFirst(
          sql`select id from create_topic(${forumId}, ${topicTitle}, '{"type":"doc"}'::jsonb, '<p></p>')`,
        );
        let postId = await conn.maybeOneFirst(
          sql`select id from posts where topic_id = ${topicId} order by id limit 1`,
        );
        if (postId == null) {
          postId = await conn.oneFirst(
            sql`select id from create_post('{"type":"doc"}'::jsonb, ${topicId}, '<p></p>')`,
          );
        }

        await clearSession(conn);
        const body = {
          type: "doc",
          content: [
            {
              type: "attachments",
              content: [mapView.id, forum.id].map((id) => ({
                type: "attachment",
                attrs: { type: "MapBookmark", id },
              })),
            },
          ],
        };
        await conn.any(sql`
          select assign_post_id_to_attached_map_bookmarks(${sql.json(body)}, ${postId})
        `);
        const attached = await conn.any(sql`
          select id::text, kind::text, post_id
          from map_bookmarks
          where id = any(${sql.array([mapView.id, forum.id], "uuid")})
        `);
        const byId = new Map(attached.map((row) => [row.id, row]));
        expect(byId.get(mapView.id).post_id).toBeNull();
        expect(byId.get(forum.id).post_id).toBe(postId);

        await createSession(conn, adminId, true, false, projectId);
        const adminTitle = await conn.oneFirst(sql`
          select (map_bookmarks_forum_topic(bookmark_by_id(${forum.id}))).title
        `);
        expect(adminTitle).toBe(topicTitle);
        const mapViewTitle = await conn.maybeOneFirst(sql`
          select (map_bookmarks_forum_topic(bookmark_by_id(${mapView.id}))).title
        `);
        expect(mapViewTitle).toBeNull();

        await createSession(conn, member, true, false, projectId);
        const hidden = await conn.maybeOneFirst(sql`
          select (map_bookmarks_forum_topic(bookmark_by_id(${forum.id}))).title
        `);
        expect(hidden).toBeNull();

        await clearSession(conn);
        await conn.any(
          sql`update access_control_lists set type = 'public' where forum_id_read = ${forumId}`,
        );
        await createSession(conn, member, true, false, projectId);
        const visible = await conn.oneFirst(sql`
          select (map_bookmarks_forum_topic(bookmark_by_id(${forum.id}))).title
        `);
        expect(visible).toBe(topicTitle);
      },
    );
  });

  test("map_view and forum bookmarks withhold images when restricted layers are present and distinguish deleted layers", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [member]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = await basemap(conn, projectId);

        const sourceId = await conn.oneFirst(sql`
          insert into data_sources (project_id, type, url)
          values (${projectId}, 'vector', 'https://example.com/{z}/{x}/{y}.pbf')
          returning id`);
        const makeLayer = async (title: string, stableId: string) => {
          const layerId = await conn.oneFirst(sql`
            insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
            values (${projectId}, ${sourceId}, ${stableId}, ${sql.json([])})
            returning id`);
          await conn.any(sql`
            insert into table_of_contents_items (
              project_id, title, is_folder, data_layer_id, stable_id
            ) values (${projectId}, ${title}, false, ${layerId}, ${stableId})`);
        };
        await makeLayer("Public Bathymetry", "pub_bathy");
        await makeLayer("Restricted Habitat", "sec_habitat");
        await conn.any(sql`
          select publish_table_of_contents_items(
            ${projectId},
            ${sql.array(["pub_bathy", "sec_habitat"], "text")}
          )`);

        await clearSession(conn);
        const secTocId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = 'sec_habitat'
            and not is_draft`);
        await conn.any(sql`
          update access_control_lists
          set type = 'admins_only'
          where table_of_contents_item_id = ${secTocId}`);

        await createSession(conn, adminId, true, false, projectId);
        const mixed = await conn.one(sql`
          select id
          from create_map_view_bookmark(
            ${slug},
            ${sql.json(style)},
            ${sql.array(["pub_bathy", "sec_habitat", "deleted_layer"], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            ${sql.json({ open: false, width: 0, isSmall: false })},
            'Ocean',
            ${sql.json({
              pub_bathy: "Public Bathymetry",
              sec_habitat: "Restricted Habitat",
              deleted_layer: "Old Removed Layer",
            })},
            'data:image/jpeg;base64,thumb',
            ${sql.json({})}
          )`);

        const publicOnlyWithDeleted = await conn.one(sql`
          select id
          from create_map_view_bookmark(
            ${slug},
            ${sql.json(style)},
            ${sql.array(["pub_bathy", "deleted_layer"], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            ${sql.json({ open: false, width: 0, isSmall: false })},
            'Ocean',
            ${sql.json({
              pub_bathy: "Public Bathymetry",
              deleted_layer: "Old Removed Layer",
            })},
            'data:image/jpeg;base64,pubthumb',
            ${sql.json({})}
          )`);

        // Attach a forum bookmark with the restricted layer to a public forum post.
        await clearSession(conn);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_mixed'
          where id = ${mixed.id}`);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_pub_only'
          where id = ${publicOnlyWithDeleted.id}`);
        const forumId = await conn.oneFirst(
          sql`insert into forums (project_id, name) values (${projectId}, 'Open Forum') returning id`,
        );
        await conn.any(
          sql`update access_control_lists set type = 'public' where forum_id_read = ${forumId}`,
        );
        await createSession(conn, adminId, true, false, projectId);
        const forumBookmark = await conn.one(sql`
          select id
          from create_map_bookmark(
            ${slug},
            true,
            ${sql.json(style)},
            ${sql.array(["pub_bathy", "sec_habitat"], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([800, 600], "int4")},
            ${sql.array([], "int4")},
            null,
            'Ocean',
            ${sql.json({
              pub_bathy: "Public Bathymetry",
              sec_habitat: "Restricted Habitat",
            })},
            ${sql.json({})},
            'data:image/jpeg;base64,forumthumb'
          )`);
        const body = {
          type: "doc",
          content: [
            {
              type: "attachments",
              content: [
                {
                  type: "attachment",
                  attrs: { type: "MapBookmark", id: forumBookmark.id },
                },
              ],
            },
          ],
        };
        const topicId = await conn.oneFirst(
          sql`select id from create_topic(${forumId}, 'Shared map', ${sql.json(body)}, '<p></p>')`,
        );
        const postId = await conn.oneFirst(
          sql`select id from posts where topic_id = ${topicId} order by id limit 1`,
        );
        await clearSession(conn);
        await conn.any(sql`
          update map_bookmarks set image_id = 'img_forum' where id = ${forumBookmark.id}`);

        // Regular member: mixed map_view withholds image, lists only sec_habitat as restricted (not deleted_layer).
        await createSession(conn, member, true, false, projectId);
        const memberMixed = await conn.one(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            b.style,
            b.layer_names,
            b.visible_data_layers,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted
          from bookmark_by_id(${mixed.id}) b`);
        expect(memberMixed.image_id).toBeNull();
        expect(memberMixed.client_generated_thumbnail).toBeNull();
        expect(memberMixed.style).toEqual({});
        expect(memberMixed.restricted_layer_ids).toEqual(["sec_habitat"]);
        expect(memberMixed.image_restricted).toBe(true);
        expect(memberMixed.layer_names).toMatchObject({
          pub_bathy: "Public Bathymetry",
          sec_habitat: "Restricted Habitat",
          deleted_layer: "Old Removed Layer",
        });

        // Public + deleted layer (no restricted layer): image stays visible.
        const memberPubDeleted = await conn.one(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted
          from bookmark_by_id(${publicOnlyWithDeleted.id}) b`);
        expect(memberPubDeleted.image_id).toBe("img_pub_only");
        expect(memberPubDeleted.client_generated_thumbnail).toBe(
          "data:image/jpeg;base64,pubthumb",
        );
        expect(memberPubDeleted.restricted_layer_ids).toEqual([]);
        expect(memberPubDeleted.image_restricted).toBe(false);

        // posts_map_bookmarks also redacts thumbnail & image for unauthorized member.
        const postBookmarks = await conn.any(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            b.layer_names,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted
          from posts p, lateral posts_map_bookmarks(p) b
          where p.id = ${postId}`);
        expect(postBookmarks).toHaveLength(1);
        expect(postBookmarks[0].image_id).toBeNull();
        expect(postBookmarks[0].client_generated_thumbnail).toBeNull();
        expect(postBookmarks[0].restricted_layer_ids).toEqual(["sec_habitat"]);
        expect(postBookmarks[0].image_restricted).toBe(true);

        // Admin sees full images on both map_view and forum post bookmark.
        await createSession(conn, adminId, true, false, projectId);
        const adminMixed = await conn.one(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted
          from bookmark_by_id(${mixed.id}) b`);
        expect(adminMixed.image_id).toBe("img_mixed");
        expect(adminMixed.client_generated_thumbnail).toBe(
          "data:image/jpeg;base64,thumb",
        );
        expect(adminMixed.restricted_layer_ids).toEqual([]);
        expect(adminMixed.image_restricted).toBe(false);

        const adminPostBookmarks = await conn.any(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            map_bookmarks_image_restricted(b) as image_restricted
          from posts p, lateral posts_map_bookmarks(p) b
          where p.id = ${postId}`);
        expect(adminPostBookmarks[0].image_id).toBe("img_forum");
        expect(adminPostBookmarks[0].client_generated_thumbnail).toBe(
          "data:image/jpeg;base64,forumthumb",
        );
        expect(adminPostBookmarks[0].image_restricted).toBe(false);
      },
    );
  });
});
