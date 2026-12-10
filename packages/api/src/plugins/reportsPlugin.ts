import {
  GeostatsLayer,
  isRasterInfo,
  isTemporalInfo,
  RasterInfo,
  TemporalInfo,
} from "@seasketch/geostats-types";
import { makeExtendSchemaPlugin, gql, embed } from "graphile-utils";
import { AnyLayer } from "mapbox-gl";
import {
  hashMetricDependency,
  MetricDependency,
  OUS_DEMOGRAPHICS_REQUIRED_COLUMNS,
} from "overlay-engine";
import { Pool, PoolClient } from "pg";
import { extractMetricDependenciesFromReportBody } from "overlay-engine";
import type {
  DirectiveNode,
  GraphQLResolveInfo,
  SelectionSetNode,
  ValueNode,
} from "graphql";
import { ensureSketchFragments } from "../sketches";
import { groupByFromStyle } from "gl-style-builder";
import {
  compressSpatialMetricSubjectsForWire,
  type FragmentSubjectCatalogEntry,
} from "../reports/compressSpatialMetricSubjects";
import {
  knownColumnName,
  normalizeColumnDetails,
  pickBestCategoryColumn,
  pickBestContinuousColumn,
  pickBestLabelColumn,
} from "./reportColumnDetails";
import { reportingLayersSql } from "./reportingLayersQuery";

/**
 * Confirms the session may load report dependency metrics: sketch viewers via
 * session_can_access_sketch, or project participants via session_has_project_access when no sketch is given.
 */
async function assertSessionCanLoadReportDependencies(
  pgClient: Pool | PoolClient,
  projectId: number,
  sketchId: number | null | undefined,
): Promise<void> {
  const { rows } = await pgClient.query<{ ok: boolean }>(
    `
      select case
        when $2::integer is null then session_has_project_access($1::integer)
        else session_can_access_sketch($2::integer)
      end as ok
    `,
    [projectId, sketchId],
  );
  if (!rows[0]?.ok) {
    throw new Error(
      sketchId != null
        ? "You do not have access to this sketch's report dependencies."
        : "You do not have access to this project's report dependencies.",
    );
  }
}

/**
 * Bulk metric JSON is implemented in PostgreSQL as `public.resolve_spatial_metrics_batch`
 * (see packages/api/migrations — graphile-migrate `current.sql` until committed).
 * Reads cached metrics first, inserts missing rows with ON CONFLICT DO NOTHING, then queues
 * a single `calculateSpatialMetricsBatch` graphile-worker job for newly inserted metrics.
 */

type ReportOverlaySourcePartial = {
  tableOfContentsItemId: number;
  stableId: string;
  sourceProcessingJobId?: string;
  outputId?: number;
  sourceUrl?: string;
  containsOverlappingFeatures?: boolean;
  mapboxGlStyles?: AnyLayer[];
  columnDetails?: Record<
    string,
    {
      type: string;
      countDistinct: number;
    }
  >;
  featureCount?: number;
  rasterBandCount?: number;
  vectorGeometryType?: string;
  styleGroupByColumn?: string;
  bestCategoryColumn?: string;
  bestContinuousColumn?: string;
  bestLabelColumn?: string;
  anyColumn?: string;
  hasOusDemographicsColumns?: boolean;
  temporal?: TemporalInfo | null;
  accessRestricted?: boolean;
  _trustedReportOverlayRead?: boolean;
  _projectId?: number;
  _isDraft?: boolean;
};

/**
 * Whether a vector source has every column required by the ous_demographics
 * metric (response_id, participants, represented_in_sector, sector). Computed
 * server-side so clients don't need full geostats just to gate the
 * OUS Demographics Table command in the report editor.
 */
function sourceHasOusDemographicsColumns(columnNames: string[]): boolean {
  const names = new Set(columnNames);
  return OUS_DEMOGRAPHICS_REQUIRED_COLUMNS.every((column) =>
    names.has(column),
  );
}

/**
 * Suggested groupBy for raster overlay sources. Returns `"value"` when there
 * are ≥2 distinct pixel classes (categories / legend labels / opaque style
 * stops, minus `s:excluded`) — same heuristic as the client
 * `defaultRasterOverlayAreaGroupBy` / `canRasterBreakdownByValue`.
 */
function rasterStyleGroupByColumn(
  geostats: unknown,
  mapboxGlStyles: AnyLayer[] | null | undefined,
): "value" | undefined {
  const excluded = new Set<string>();
  if (mapboxGlStyles?.length) {
    for (const layer of mapboxGlStyles) {
      const raw = (layer as { metadata?: { [k: string]: unknown } })?.metadata?.[
        "s:excluded"
      ];
      if (!Array.isArray(raw)) continue;
      for (const v of raw) {
        if (typeof v === "number" && Number.isFinite(v)) {
          excluded.add(String(Math.round(v)));
        } else if (typeof v === "string" && v.length > 0) {
          excluded.add(v);
        }
      }
    }
  }

  const values = new Set<string>();
  const push = (key: string) => {
    if (key && !excluded.has(key)) values.add(key);
  };

  if (isRasterInfo(geostats)) {
    const categories = geostats.bands?.[0]?.stats?.categories ?? [];
    for (const bucket of categories) {
      if (!Array.isArray(bucket) || typeof bucket[0] !== "number") continue;
      push(String(Math.round(bucket[0])));
    }
  }

  if (values.size === 0 && mapboxGlStyles?.length) {
    for (const layer of mapboxGlStyles) {
      const labels = (layer as { metadata?: { [k: string]: unknown } })
        ?.metadata?.["s:legend-labels"];
      if (labels && typeof labels === "object" && !Array.isArray(labels)) {
        for (const key of Object.keys(labels as Record<string, unknown>)) {
          push(key);
        }
      }
    }
  }

  if (values.size === 0 && mapboxGlStyles?.length) {
    for (const layer of mapboxGlStyles) {
      if (layer.type !== "raster" || !("paint" in layer) || !layer.paint) {
        continue;
      }
      const rasterColor = (layer.paint as Record<string, unknown>)[
        "raster-color"
      ];
      if (!Array.isArray(rasterColor) || rasterColor.length < 3) continue;
      const fn = rasterColor[0];
      if (fn === "step") {
        for (let i = 3; i < rasterColor.length; i += 2) {
          const stop = rasterColor[i];
          const color = rasterColor[i + 1];
          if (
            typeof stop === "number" &&
            isOpaqueRasterStyleColor(color)
          ) {
            push(String(Math.round(stop)));
          }
        }
      } else if (fn === "match") {
        let i = 2;
        while (i < rasterColor.length) {
          if (i === rasterColor.length - 1) break;
          const input = rasterColor[i];
          const color = rasterColor[i + 1];
          if (isOpaqueRasterStyleColor(color)) {
            if (typeof input === "number") {
              push(String(Math.round(input)));
            } else if (typeof input === "string") {
              push(input);
            }
          }
          i += 2;
        }
      }
    }
  }

  return values.size >= 2 ? "value" : undefined;
}

function isOpaqueRasterStyleColor(color: unknown): boolean {
  if (typeof color !== "string" || color.length === 0) return false;
  if (/transparent/i.test(color)) return false;
  // rgba(..., 0) / hsla(..., 0)
  if (/^(?:rgba?|hsla?)\([^)]*,\s*0(?:\.0+)?\s*\)$/i.test(color)) return false;
  return true;
}

function styleGroupByColumnForSource(args: {
  geostats?: unknown;
  mapboxGlStyles?: AnyLayer[] | null;
  vectorGeometryType?: string | null;
  columnNames: Set<string>;
  rasterBandCount?: number | null;
}): string | undefined {
  if (args.rasterBandCount != null && args.rasterBandCount >= 1) {
    return rasterStyleGroupByColumn(args.geostats, args.mapboxGlStyles);
  }
  if (!args.vectorGeometryType) {
    return undefined;
  }
  return groupByFromStyle(
    args.mapboxGlStyles,
    args.vectorGeometryType,
    args.columnNames,
  );
}

const ReportsPlugin = makeExtendSchemaPlugin((build) => {
  const { pgSql: sql } = build;
  return {
    typeDefs: gql`
      type GeographySubject {
        id: Int!
      }

      type FragmentSubject {
        hash: String!
        geographies: [Int!]!
        sketches: [Int!]!
      }

      union MetricSubject = GeographySubject | FragmentSubject

      type MetricParameters {
        groupBy: String
        includedColumns: [String!]
        """
        Deprecated: use includedColumns. Never written by current report widgets;
        kept so older clients can still query the field.
        """
        valueColumn: String @deprecated(reason: "Use includedColumns instead")
        bufferDistanceKm: Float
        maxResults: Int
        maxDistanceKm: Float
        """
        Ocean-bitmap cell size for distance-to-features. low, medium, or high.
        Omitted means high.
        """
        resolution: String
        sourceHasOverlappingFeatures: Boolean
        vrm: String
      }

      type CompatibleSpatialMetric {
        id: BigInt!
        type: String!
        updatedAt: Datetime
        createdAt: Datetime!
        value: JSON
        state: SpatialMetricState!
        parameters: MetricParameters!
        subject: MetricSubject
        """
        When present with a null subject, geography id (project_geography.id).
        """
        g: Int
        """
        When present with a null subject, index into ReportOverlayDependencies.fragmentSubjectCatalog / DraftReportDependenciesResults.fragmentSubjectCatalog.
        """
        f: Int
        errorMessage: String
        progress: Int
        jobKey: String
        sourceProcessingJobDependency: String
        sourceUrl: String
        eta: Datetime
        startedAt: Datetime
        completedAt: Datetime
        durationSeconds: Float
        dependencyHash: String!
      }

      type ReportOverlaySource {
        tableOfContentsItemId: Int!
        stableId: String!
        tableOfContentsItem: TableOfContentsItem!
        geostats: JSON!
        mapboxGlStyles: JSON!
        sourceProcessingJob: SourceProcessingJob!
        sourceProcessingJobId: String!
        outputId: Int!
        output: DataUploadOutput
        sourceUrl: String
        """
        True when the current session does not have direct TOC access to view
        this layer on the map (e.g. admins-only or group-restricted ACL), even
        though the report is permitted to compute summary metrics from it.
        """
        accessRestricted: Boolean
        # Whether the source contains overlapping features. This is used to
        # determine if the source should be processed with the overlapping
        # features flag set. Only applicable to polygon sources.
        containsOverlappingFeatures: Boolean
        """
        Number of bands in the source if raster. Otherwise null.
        """
        rasterBandCount: Int
        """
        GeoJSON geometry type, if the source is a vector layer.
        """
        vectorGeometryType: String
        """
        Suggested groupBy for report widgets. For vectors: the attribute used
        by categorical map symbology. For categorical single-band rasters: the
        literal "value" (pixel class). Null when a single total row is better.
        """
        styleGroupByColumn: String
        """
        The best column to use for report widgets that display a categorical
        breakdown of the data. If AI Data Analyst Notes are available, they
        will inform the choice. Otherwise a string column with low cardinality
        will be picked first, followed by low cardinality numeric columns.
        """
        bestCategoryColumn: String
        """
        The best column to use for numerical report widgets. If AI Data Analyst
        Notes are available, they will inform the choice. Otherwise a numeric
        column with high variance will be picked first, followed by any numeric
        column. Could be null if no numeric columns are available.
        """
        bestContinuousColumn: String
        """
        When determining what column to use for an inline metric or block
        widget, it may be that no categorical or continuous column is available.
        In that case, we need at least one column to use for the metric. It's
        possible the vector layer has no columns, in which case it probably
        shouldn't even appear in any lists for reporting.
        """
        anyColumn: String
        """
        The best column to use for label rendering. If AI Data Analyst Notes are
        available, they will inform the choice. Otherwise a string column with
        high cardinality will be picked.
        """
        bestLabelColumn: String
        """
        True when the source has every column required by the ous_demographics
        metric (response_id, participants, represented_in_sector, sector).
        Used to gate the superuser-only OUS Demographics Table widget.
        """
        hasOusDemographicsColumns: Boolean
        """
        TemporalInfo from the overlay's data source, if assigned. Applies to
        vector, raster, and remote layers. Time-series report widgets use it
        to place the source on a time axis.
        """
        temporal: TemporalInfo
      }

      input NodeDependency {
        # e.g. "total_area", "presence", "presence_table", "column_values", "raster_stats", "raster_overlay_area", "distance_to_shore", "distance_to_features_over_water", "ous_demographics"
        type: String!
        # "fragments" or "geographies"
        subjectType: String!
        stableId: String
        geographies: [Int!]
        parameters: JSON
        hash: String!
      }

      type CardDependencyLists {
        cardId: Int!
        metrics: [BigInt!]!
        # References the stable id of the related layer (table of contents item)
        overlaySources: [String!]!
      }

      """
      A metric dependency could not be resolved to an overlay source in this project
      (e.g. stable id from another project after copy/paste). Metrics for this hash are omitted;
      affectedCardIds lists report cards that reference the dependency.
      """
      type ReportDependencyResolutionError {
        dependencyHash: String!
        stableId: String
        metricType: String!
        subjectType: String!
        message: String!
        affectedCardIds: [Int!]!
      }

      type ReportOverlayDependencies {
        ready: Boolean!
        metrics: [CompatibleSpatialMetric!]!
        cardDependencyLists: [CardDependencyLists!]!
        fragmentSubjectCatalog: [FragmentSubject!]!
        dependencyResolutionErrors: [ReportDependencyResolutionError!]!
      }

      extend type Report {
        dependencies(sketchId: Int): ReportOverlayDependencies!
          @requires(columns: ["id", "project_id", "sketch_class_id"])
        overlaySources: [ReportOverlaySource!]!
          @requires(columns: ["id", "project_id"])
      }

      input DraftDependenciesInput {
        nodeDependencies: [NodeDependency!]!
        sketchId: Int
      }

      type DraftReportDependenciesResults {
        ready: Boolean!
        sketchId: Int!
        metrics: [CompatibleSpatialMetric!]!
        fragmentSubjectCatalog: [FragmentSubject!]!
        dependencyResolutionErrors: [ReportDependencyResolutionError!]!
      }

      type DraftReportOverlaySourcesResults {
        ready: Boolean!
        sketchId: Int!
        overlaySources: [ReportOverlaySource!]!
      }

      extend type Query {
        draftReportDependencies(
          input: DraftDependenciesInput
        ): DraftReportDependenciesResults!
        draftReportOverlaySources(
          input: DraftDependenciesInput
        ): DraftReportOverlaySourcesResults!
      }

      extend type Project {
        reportingLayers: [ReportOverlaySource!]! @requires(columns: ["id"])
      }

      extend type RelatedReportCard {
        sketchClass: SketchClass! @requires(columns: ["sketch_class_id"])
      }
    `,
    resolvers: {
      MetricSubject: {
        __resolveType(obj: { hash?: string; id?: number }) {
          if (obj && typeof obj === "object") {
            if (obj.hash != null) {
              return "FragmentSubject";
            }
            if (obj.id != null) {
              return "GeographySubject";
            }
          }
          return "GeographySubject";
        },
      },
      RelatedReportCard: {
        async sketchClass(
          relatedReportCard,
          args,
          context,
          { graphile: { selectGraphQLResultFromTable } },
        ) {
          const rows = await selectGraphQLResultFromTable(
            sql.fragment`sketch_classes`,
            (tableAlias, sqlBuilder) => {
              return sqlBuilder.where(
                sql.fragment`${tableAlias}.id = ${sql.value(
                  relatedReportCard.sketchClassId,
                )}`,
              );
            },
          );
          return rows[0];
        },
      },
      Project: {
        async reportingLayers(project, args, context, resolveInfo) {
          const { pgClient } = context;
          const wantGeostats = resolveInfoRequestsTopLevelField(
            resolveInfo,
            "geostats",
          );
          const wantStyleGroupByColumn = resolveInfoRequestsTopLevelField(
            resolveInfo,
            "styleGroupByColumn",
          );
          const wantMapboxGlStyles = resolveInfoRequestsTopLevelField(
            resolveInfo,
            "mapboxGlStyles",
          );

          const result = await pgClient.query(
            reportingLayersSql(wantGeostats),
            [project.id],
          );
          if (wantGeostats) {
            for (const row of result.rows) {
              stripUnnecessaryGeostatsFields(row.geostats, false);
            }
          }
          return result.rows.map((row: any) => {
            const columnDetails = normalizeColumnDetails(row.column_details);
            const columnNames = Object.keys(columnDetails);
            return {
              __typename: "ReportOverlaySource",
              stableId: row.stable_id,
              tableOfContentsItemId: row.table_of_contents_item_id,
              sourceProcessingJobId: row.source_processing_job_id,
              outputId: row.output_id,
              sourceUrl: row.source_url,
              containsOverlappingFeatures: row.contains_overlapping_features,
              rasterBandCount: row.raster_band_count,
              vectorGeometryType: row.vector_geometry_type,
              bestCategoryColumn:
                knownColumnName(columnDetails, row.ai_best_category_column) ||
                pickBestCategoryColumn(columnDetails, row.feature_count),
              bestContinuousColumn:
                knownColumnName(columnDetails, row.ai_best_numeric_column) ||
                pickBestContinuousColumn(columnDetails, row.feature_count),
              bestLabelColumn:
                knownColumnName(columnDetails, row.ai_best_label_column) ||
                pickBestLabelColumn(columnDetails, row.feature_count),
              anyColumn: columnNames[0],
              hasOusDemographicsColumns:
                sourceHasOusDemographicsColumns(columnNames),
              ...(wantGeostats ? { geostats: row.geostats } : {}),
              temporal: isTemporalInfo(row.temporal) ? row.temporal : null,
              ...(wantMapboxGlStyles
                ? { mapboxGlStyles: row.mapbox_gl_styles }
                : {}),
              ...(wantStyleGroupByColumn
                ? {
                    styleGroupByColumn: styleGroupByColumnForSource({
                      geostats: row.geostats,
                      mapboxGlStyles: row.mapbox_gl_styles,
                      vectorGeometryType: row.vector_geometry_type,
                      columnNames: new Set(columnNames),
                      rasterBandCount: row.raster_band_count,
                    }),
                  }
                : {}),
            };
          });
        },
      },
      Report: {
        async dependencies(
          report,
          args,
          context: { pgClient: PoolClient; adminPool?: Pool },
        ) {
          await assertSessionCanLoadReportDependencies(
            context.pgClient,
            report.projectId,
            args.sketchId ?? null,
          );
          // Use the same client as `ensureSketchFragments` / PostGraphile (not
          // `adminPool`). Otherwise `resolve_spatial_metrics_batch` runs on
          // another connection while fragment inserts are still uncommitted in
          // the GraphQL transaction, and inserts into `spatial_metrics` fail
          // the FK to `fragments` until the request finishes (symptom: first
          // report open errors, reload works).
          const metricsPool = context.pgClient;
          return await getOrCreateReportDependencies(
            report.id,
            context.pgClient,
            report.projectId,
            args.sketchId,
            {
              metricsPool,
              trustedReportDependencyReads: true,
            },
          );
        },
        async overlaySources(report, args, context) {
          await assertSessionCanLoadReportDependencies(
            context.pgClient,
            report.projectId,
            null,
          );
          return await getReportOverlaySources(
            report.id,
            context.pgClient,
            report.projectId,
            {
              trustedTocRlsBypass: true,
            },
          );
        },
      },
      ReportOverlaySource: {
        async tableOfContentsItem(
          reportOverlaySource,
          args,
          context,
          { graphile: { selectGraphQLResultFromTable } },
        ) {
          if (
            reportOverlaySource._trustedReportOverlayRead &&
            reportOverlaySource._projectId != null &&
            typeof reportOverlaySource._isDraft === "boolean"
          ) {
            const rows = await selectGraphQLResultFromTable(
              sql.fragment`report_overlay_table_of_contents_item(${sql.value(
                reportOverlaySource._projectId,
              )}::integer, ${sql.value(
                reportOverlaySource.tableOfContentsItemId,
              )}::integer, ${sql.value(
                reportOverlaySource._isDraft,
              )}::boolean)`,
              () => {},
            );
            return rows[0];
          }
          const rows = await selectGraphQLResultFromTable(
            sql.fragment`table_of_contents_items`,
            (tableAlias, sqlBuilder) => {
              return sqlBuilder.where(
                sql.fragment`${tableAlias}.id = ${sql.value(
                  reportOverlaySource.tableOfContentsItemId,
                )}`,
              );
            },
          );
          return rows[0];
        },
        temporal(reportOverlaySource) {
          return isTemporalInfo(reportOverlaySource.temporal)
            ? reportOverlaySource.temporal
            : null;
        },
        async sourceProcessingJob(
          reportOverlaySource,
          args,
          context,
          { graphile: { selectGraphQLResultFromTable } },
        ) {
          const rows = await selectGraphQLResultFromTable(
            sql.fragment`source_processing_jobs`,
            (tableAlias, sqlBuilder) => {
              return sqlBuilder.where(
                sql.fragment`${tableAlias}.job_key = ${sql.value(
                  reportOverlaySource.sourceProcessingJobId,
                )}`,
              );
            },
          );
          return rows[0];
        },
        async output(
          reportOverlaySource,
          args,
          context,
          { graphile: { selectGraphQLResultFromTable } },
        ) {
          if (reportOverlaySource.outputId == null) {
            return null;
          }
          if (
            reportOverlaySource._trustedReportOverlayRead &&
            reportOverlaySource._projectId != null &&
            typeof reportOverlaySource._isDraft === "boolean"
          ) {
            const rows = await selectGraphQLResultFromTable(
              sql.fragment`report_overlay_data_upload_output(${sql.value(
                reportOverlaySource._projectId,
              )}::integer, ${sql.value(
                reportOverlaySource.tableOfContentsItemId,
              )}::integer, ${sql.value(
                reportOverlaySource.outputId,
              )}::integer, ${sql.value(
                reportOverlaySource._isDraft,
              )}::boolean)`,
              () => {},
            );
            return rows[0];
          }
          const rows = await selectGraphQLResultFromTable(
            sql.fragment`data_upload_outputs`,
            (tableAlias, sqlBuilder) => {
              return sqlBuilder.where(
                sql.fragment`${tableAlias}.id = ${sql.value(
                  reportOverlaySource.outputId,
                )}`,
              );
            },
          );
          return rows[0];
        },
      },
      Query: {
        async draftReportDependencies(root, args, context, resolveInfo) {
          const { pgClient } = context as {
            pgClient: PoolClient;
          };
          const pool = pgClient;
          const sketchId = args.input.sketchId;
          // First, make sure the sketch exists
          const { rows: sketchRows } = await pgClient.query(
            `select sketches.id, sketch_classes.project_id as project_id, session_is_admin(sketch_classes.project_id) as is_admin from sketches inner join sketch_classes on sketches.sketch_class_id = sketch_classes.id where sketches.id = $1`,
            [sketchId],
          );
          if (sketchRows.length === 0) {
            throw new Error("Sketch not found");
          }
          if (!sketchRows[0].is_admin) {
            throw new Error(
              "You are not authorized to access draft metrics for this sketch.",
            );
          }
          const sketch = sketchRows[0];
          const projectId = sketch.project_id;

          // Retrieve all fragments related to the sketch (if any)
          const fragments = await ensureSketchFragments(
            sketchId,
            projectId,
            pgClient,
          );

          // Retrieve all geographies related to the project
          const { rows: geogs } = await pool.query(
            `select name, id from project_geography where project_id = $1`,
            [projectId],
          );
          if (geogs.length === 0) {
            throw new Error("No geographies found");
          }

          // Same as Report.dependencies: batch metric SQL must use `pgClient`
          // so rows see fragment inserts in the same PostGraphile transaction.
          const metricsPool = pgClient;
          const { metrics, resolutionErrors } =
            await createMetricsForDependencies(
              pgClient,
              args.input.nodeDependencies as MetricDependency[],
              true,
              projectId,
              fragments,
              geogs,
              undefined,
              { metricsPool },
            );

          const { metrics: wireMetrics, fragmentSubjectCatalog } =
            compressSpatialMetricSubjectsForWire(metrics);

          return {
            metrics: wireMetrics as typeof metrics,
            fragmentSubjectCatalog,
            dependencyResolutionErrors: resolutionErrors.map((e) => ({
              ...e,
              affectedCardIds: [],
            })),
            ready:
              resolutionErrors.length === 0 &&
              !metrics.find((m) => m.state !== "complete"),
            sketchId,
          };
        },
        async draftReportOverlaySources(root, args, context, resolveInfo) {
          const { pgClient } = context;
          const sketchId = args.input.sketchId;
          // First, make sure the sketch exists
          const { rows: sketchRows } = await pgClient.query(
            `select sketches.id, sketch_classes.project_id as project_id, session_is_admin(sketch_classes.project_id) as is_admin from sketches inner join sketch_classes on sketches.sketch_class_id = sketch_classes.id where sketches.id = $1`,
            [sketchId],
          );
          if (sketchRows.length === 0) {
            throw new Error("Sketch not found");
          }
          if (!sketchRows[0].is_admin) {
            throw new Error(
              "You are not authorized to access draft overlay source dependencies for this sketch.",
            );
          }
          // Build overlay source list directly from nodeDependencies.
          const overlaySourcesMap = await getOverlaySourcesForDependencies(
            pgClient,
            args.input.nodeDependencies,
            true,
            { projectId: sketchRows[0].project_id },
          );
          const overlaySources = Object.values(overlaySourcesMap);

          // Determine readiness based on related source processing jobs.
          const jobKeys = overlaySources
            .map((s) => s.sourceProcessingJobId)
            .filter((k): k is string => !!k);
          const ready = await areSourceProcessingJobsReady(pgClient, jobKeys);

          return { ready, overlaySources, sketchId };
        },
      },
    },
  };
});

async function getOrCreateReportDependencies(
  reportId: number,
  pool: Pool | PoolClient,
  projectId: number,
  sketchId?: number,
  options?: {
    metricsPool?: Pool | PoolClient;
    /** Set only after assertSessionCanLoadReportDependencies (Report.dependencies resolver). */
    trustedReportDependencyReads?: boolean;
  },
) {
  const trustedReads = options?.trustedReportDependencyReads === true;

  const isDraftPromise = isDraftReport(reportId, projectId, pool);

  const fragmentsPromise = sketchId
    ? ensureSketchFragments(sketchId, projectId, pool as PoolClient, {
        skipSketchRlsCheck: trustedReads,
      })
    : Promise.resolve([] as string[]);

  const geogsPromise = pool
    .query<{
      name: string;
      id: number;
    }>(`select name, id from project_geography where project_id = $1`, [
      projectId,
    ])
    .then(({ rows: geogs }) => geogs);

  const cardsPromise = pool.query(
    `
      select 
        rc.id, 
        rc.component_settings,
        rc.body
      from 
        report_cards rc
      where 
        rc.id in (select report_card_ids_for_report($1))
      group by rc.id, rc.component_settings`,
    [reportId],
  );

  const [isDraft, fragments, geogs, cards] = await Promise.all([
    isDraftPromise,
    fragmentsPromise,
    geogsPromise,
    cardsPromise,
  ]);

  if (geogs.length === 0) {
    throw new Error("No geographies found");
  }

  const results: {
    ready: boolean;
    metrics: any[];
    cardDependencyLists: {
      cardId: number;
      metrics: number[];
      overlaySources: string[];
    }[];
    fragmentSubjectCatalog: FragmentSubjectCatalogEntry[];
    dependencyResolutionErrors: {
      dependencyHash: string;
      stableId?: string;
      metricType: string;
      subjectType: string;
      message: string;
      affectedCardIds: number[];
    }[];
  } = {
    ready: true,
    metrics: [] as any[],
    cardDependencyLists: [] as {
      cardId: number;
      metrics: number[];
      overlaySources: string[];
    }[],
    fragmentSubjectCatalog: [],
    dependencyResolutionErrors: [],
  };

  const perCard = cards.rows.map((card: { id: number; body: unknown }) => ({
    cardId: card.id,
    dependencies: extractMetricDependenciesFromReportBody(
      card.body as Parameters<
        typeof extractMetricDependenciesFromReportBody
      >[0],
    ),
  }));

  const allStableIds = new Set<string>();
  for (const pc of perCard) {
    for (const dep of pc.dependencies) {
      if (dep.stableId) {
        allStableIds.add(dep.stableId);
      }
    }
  }

  const overlayRefs = await getOverlaySourceRefsByStableIds(
    pool,
    Array.from(allStableIds),
    isDraft,
    {
      projectId,
      trustedTocRlsBypass: trustedReads,
    },
  );

  const overlaySourceUrls: { [stableId: string]: string } = {};
  for (const stableId in overlayRefs) {
    if (overlayRefs[stableId]?.sourceUrl) {
      overlaySourceUrls[stableId] = overlayRefs[stableId].sourceUrl!;
    }
  }

  const globalHashSeen = new Set<string>();
  const uniqueDepsForReport: MetricDependency[] = [];
  for (const pc of perCard) {
    for (const dep of pc.dependencies) {
      const h = hashMetricDependency(dep, overlaySourceUrls);
      if (globalHashSeen.has(h)) {
        continue;
      }
      globalHashSeen.add(h);
      uniqueDepsForReport.push(dep);
    }
  }

  const { metrics: batchMetrics, resolutionErrors: rawResolutionErrors } =
    await createMetricsForDependencies(
      pool,
      uniqueDepsForReport,
      isDraft,
      projectId,
      fragments,
      geogs,
      overlayRefs,
      {
        metricsPool: options?.metricsPool,
        trustedTocRlsBypass: trustedReads,
      },
    );

  results.dependencyResolutionErrors =
    enrichReportDependencyResolutionErrorsWithCardIds(
      rawResolutionErrors,
      perCard,
      overlaySourceUrls,
    );

  const metricsByHash = new Map<string, any[]>();
  const seenMetricIds = new Set<number>();
  for (const metric of batchMetrics) {
    if (!metric || metric.id == null) {
      continue;
    }
    const h = metric.dependencyHash as string;
    if (!metricsByHash.has(h)) {
      metricsByHash.set(h, []);
    }
    metricsByHash.get(h)!.push(metric);
    if (!seenMetricIds.has(metric.id)) {
      seenMetricIds.add(metric.id);
      results.metrics.push(metric);
    }
  }

  for (const pc of perCard) {
    const cardDependencyList = {
      cardId: pc.cardId,
      metrics: [] as number[],
      overlaySources: [] as string[],
    };

    const cardOverlaySources = new Set<string>();
    for (const dep of pc.dependencies) {
      if (dep.stableId) {
        cardOverlaySources.add(dep.stableId);
      }
    }
    cardDependencyList.overlaySources = Array.from(cardOverlaySources);

    const orderedHashesForCard: string[] = [];
    const processedHash = new Set<string>();
    for (const dep of pc.dependencies) {
      const h = hashMetricDependency(dep, overlaySourceUrls);
      if (processedHash.has(h)) {
        continue;
      }
      processedHash.add(h);
      orderedHashesForCard.push(h);
    }

    for (const h of orderedHashesForCard) {
      const forHash = metricsByHash.get(h);
      if (forHash) {
        for (const m of forHash) {
          cardDependencyList.metrics.push(m.id);
        }
      }
    }

    results.cardDependencyLists.push(cardDependencyList);
  }

  const { metrics: wireMetrics, fragmentSubjectCatalog } =
    compressSpatialMetricSubjectsForWire(results.metrics);
  results.metrics = wireMetrics as typeof results.metrics;
  results.fragmentSubjectCatalog = fragmentSubjectCatalog;

  results.ready =
    results.dependencyResolutionErrors.length === 0 &&
    !results.metrics.find((m) => m.state !== "complete");

  return results;
}

async function getReportOverlaySources(
  reportId: number,
  pool: Pool | PoolClient,
  projectId: number,
  options?: {
    trustedTocRlsBypass?: boolean;
  },
): Promise<ReportOverlaySourcePartial[]> {
  const isDraft = await isDraftReport(reportId, projectId, pool);

  const cards = await pool.query(
    `
      select 
        rc.id, 
        rc.body
      from 
        report_cards rc
      where 
        rc.id in (select report_card_ids_for_report($1))
      group by rc.id, rc.body`,
    [reportId],
  );

  const allDependencies: MetricDependency[] = [];
  for (const card of cards.rows) {
    const deps = extractMetricDependenciesFromReportBody(
      card.body as Parameters<
        typeof extractMetricDependenciesFromReportBody
      >[0],
    );
    allDependencies.push(...deps);
  }

  const overlaySourcesMap = await getOverlaySourcesForDependencies(
    pool,
    allDependencies,
    isDraft,
    {
      projectId,
      trustedTocRlsBypass: options?.trustedTocRlsBypass === true,
    },
  );

  return Object.values(overlaySourcesMap);
}

async function areSourceProcessingJobsReady(
  pool: Pool | PoolClient,
  jobKeys: string[],
): Promise<boolean> {
  if (jobKeys.length === 0) {
    return true;
  }
  const { rows } = await pool.query<{ count: string }>(
    `
      select count(*)::text as count
      from source_processing_jobs
      where job_key = ANY($1::text[])
        and state not in ('complete', 'error')
    `,
    [jobKeys],
  );
  return (rows[0]?.count || "0") === "0";
}

/** Exported for integration tests; core resolver is `resolve_spatial_metrics_batch` in SQL. */
export async function getOrCreateSpatialMetricsBatch(
  pool: Pool | PoolClient,
  inputs: Array<{
    subjectFragmentId?: string;
    subjectGeographyId?: number;
    type: string;
    overlaySourceUrl?: string;
    parameters: any;
    sourceProcessingJobDependency?: string;
    projectId: number;
    dependencyHash: string;
  }>,
): Promise<any[]> {
  const subjectFragmentIds: (string | null)[] = [];
  const subjectGeographyIds: (number | null)[] = [];
  const types: string[] = [];
  const overlaySourceUrls: (string | null)[] = [];
  const parameters: any[] = [];
  const sourceProcessingJobDependencies: (string | null)[] = [];
  const projectIds: number[] = [];
  const dependencyHashes: string[] = [];

  for (const input of inputs) {
    if (!input.subjectFragmentId && !input.subjectGeographyId) {
      throw new Error(
        "Either subjectFragmentId or subjectGeographyId must be provided",
      );
    }
    let overlaySourceUrl = input.overlaySourceUrl;
    if (input.type === "distance_to_shore" && !overlaySourceUrl) {
      overlaySourceUrl = "https://uploads.seasketch.org/land-big-2.fgb";
    }
    if (
      input.type !== "total_area" &&
      !overlaySourceUrl &&
      !input.sourceProcessingJobDependency
    ) {
      if (input.sourceProcessingJobDependency) {
        // likely the preprocessed report output just isn't finished yet.
        // don't return anything for this one
        continue;
      } else {
        throw new Error(
          `overlaySourceUrl or sourceProcessingJobDependency must be provided for metric type "${input.type}" (subject fragment ${input.subjectFragmentId ?? "n/a"}, geography ${input.subjectGeographyId ?? "n/a"})`,
        );
      }
    }

    subjectFragmentIds.push(input.subjectFragmentId || null);
    subjectGeographyIds.push(input.subjectGeographyId || null);
    types.push(input.type);
    overlaySourceUrls.push(overlaySourceUrl || null);
    parameters.push(input.parameters || {});
    sourceProcessingJobDependencies.push(
      input.sourceProcessingJobDependency || null,
    );
    projectIds.push(input.projectId);
    dependencyHashes.push(input.dependencyHash);
  }

  const queryParams = [
    subjectFragmentIds,
    subjectGeographyIds,
    types,
    overlaySourceUrls,
    parameters,
    sourceProcessingJobDependencies,
    projectIds,
    dependencyHashes,
  ];
  const result = await pool.query<{ ord: number; metric: unknown }>(
    `
      SELECT ord, metric
      FROM resolve_spatial_metrics_batch(
        $1::text[],
        $2::int[],
        $3::text[],
        $4::text[],
        $5::jsonb[],
        $6::text[],
        $7::int[],
        $8::text[]
      )
    `,
    queryParams,
  );

  return result.rows.map((row) => row.metric);
}

/**
 * Can be used to start calculating report metrics for a sketch. Useful if we
 * want to run them as soon as a sketch is saved rather than waiting for the
 * user to open the report. To avoid permission issues, and to keep work off the
 * main thread, this is designed to be run by the
 * tasks/startMetricCalculationsForSketch.ts graphile-worker task.
 *
 * If the sketch belongs to a parent collection, metrics are started using that
 * collection sketch id. {@link ensureSketchFragments} resolves fragments via
 * `get_fragment_hashes_for_sketch`, which includes all child sketches under a
 * collection, so one dependency pass covers the whole collection.
 */
export async function startMetricCalculationsForSketch(
  pool: Pool | PoolClient,
  sketchId: number,
  draft?: boolean,
) {
  // get sketch_class data first
  const { rows: sketchClassRows } = await pool.query<{
    id: number;
    project_id: number;
    effective_report_id: number | null;
  }>(
    `
      select
        sc.id,
        sc.project_id,
        case
          when $2::boolean then coalesce(primary_assignment.draft_report_id, sc.draft_report_id)
          else coalesce(
            (
              select r.id
              from reports r
              where r.draft_id = coalesce(primary_assignment.draft_report_id, sc.draft_report_id)
                and r.version > 0
              order by r.version desc, r.created_at desc
              limit 1
            ),
            sc.report_id,
            coalesce(primary_assignment.draft_report_id, sc.draft_report_id)
          )
        end as effective_report_id
      from sketch_classes sc
      left join lateral (
        select scr.draft_report_id
        from sketch_class_reports scr
        where scr.sketch_class_id = sc.id
          and scr.is_primary = true
        order by scr.updated_at desc, scr.created_at desc
        limit 1
      ) as primary_assignment on true
      where sc.id = (select sketch_class_id from sketches where id = $1)
    `,
    [sketchId, draft === true],
  );
  const sketchClass = sketchClassRows[0];
  if (!sketchClass) {
    throw new Error("Sketch class not found");
  }
  const reportId = sketchClass.effective_report_id;
  if (!reportId) {
    return;
  }

  const { rows: parentRows } = await pool.query<{
    get_parent_collection_id: number | null;
  }>(
    `select get_parent_collection_id('sketch', $1) as get_parent_collection_id`,
    [sketchId],
  );
  const parentCollectionId = parentRows[0]?.get_parent_collection_id ?? null;
  const targetSketchId = parentCollectionId ?? sketchId;

  return await getOrCreateReportDependencies(
    reportId,
    pool,
    sketchClass.project_id,
    targetSketchId,
  );
}

/**
 * Pre-warms geography "size" (total_area) metrics for newly created
 * geographies so they are already calculated (or at least in progress) by the
 * time a user first opens a report. Geography size is the slowest metric in
 * the default report, since it requires clipping & measuring the geography's
 * layers in the overlay worker.
 *
 * The dependency hash must match what report resolvers compute for the
 * `{ type: "total_area", subjectType: "geographies" }` dependency extracted
 * from report card bodies (e.g. the default Size card). Since that dependency
 * has no stableId or parameters, the hash is a constant and the
 * resolve_spatial_metrics_batch cache lookup will hit these pre-created rows.
 */
export async function startGeographySizeMetricCalculations(
  pool: Pool | PoolClient,
  projectId: number,
  geographyIds: number[],
) {
  if (geographyIds.length === 0) {
    return;
  }
  const dependencyHash = hashMetricDependency(
    { type: "total_area", subjectType: "geographies" },
    {},
  );
  await getOrCreateSpatialMetricsBatch(
    pool,
    geographyIds.map((geographyId) => ({
      subjectGeographyId: geographyId,
      type: "total_area",
      parameters: {},
      projectId,
      dependencyHash,
    })),
  );
}

export default ReportsPlugin;

/**
 * Get overlay sources for a list of stable ids. Depending on the isDraft flag,
 * this will return overlay sources from the draft or published layer list.
 *
 * The return type, ReportOverlaySourcePartial, can be fed into the graphql
 * resolver to produce full ReportOverlaySource objects.
 *
 * @param pool
 * @param stableIds
 * @param isDraft
 * @returns A map of stable ids to overlay source objectss
 */
type OverlaySourceTrustedRow = {
  table_of_contents_item_id: number;
  stable_id: string;
  source_url: string | null;
  source_processing_job_id: string | null;
  output_id: number | null;
  geostats: ({ layers: GeostatsLayer[] } | RasterInfo) | null;
  temporal: TemporalInfo | null;
  mapbox_gl_styles: AnyLayer[] | null;
  contains_overlapping_features: boolean | null;
  raster_band_count: number | null;
  vector_geometry_type: string | null;
  feature_count: number | null;
  ai_best_label_column: string | null;
  ai_best_category_column: string | null;
  ai_best_numeric_column: string | null;
  access_restricted: boolean | null;
};

type OverlaySourceQueryRow = ReportOverlaySourcePartial & {
  geostats?: { layers: GeostatsLayer[] } | RasterInfo;
  mapboxGlStyles?: AnyLayer[];
  ai_best_label_column?: string;
  ai_best_category_column?: string;
  ai_best_numeric_column?: string;
};

async function getOverlaySourcesByStableIds(
  pool: Pool | PoolClient,
  stableIds: string[],
  isDraft: boolean,
  keepHistogram?: { [stableId: string]: boolean },
  overlayOpts?: {
    projectId?: number;
    trustedTocRlsBypass?: boolean;
  },
): Promise<{
  [stableId: string]: ReportOverlaySourcePartial;
}> {
  const results: {
    [stableId: string]: ReportOverlaySourcePartial;
  } = {};
  if (stableIds.length > 0) {
    const projectId = overlayOpts?.projectId;
    const trustedBypass =
      overlayOpts?.trustedTocRlsBypass === true && projectId != null;

    let overlaySourceRows: OverlaySourceQueryRow[];

    if (trustedBypass) {
      const { rows: trustedRows } = await pool.query<OverlaySourceTrustedRow>(
        `
          select *
          from report_overlay_sources_by_stable_ids($1::integer, $2::text[], $3::boolean)
        `,
        [projectId, stableIds, isDraft],
      );
      overlaySourceRows = trustedRows.map((r) => ({
        tableOfContentsItemId: r.table_of_contents_item_id,
        stableId: r.stable_id,
        sourceUrl: r.source_url ?? undefined,
        sourceProcessingJobId: r.source_processing_job_id ?? undefined,
        outputId: r.output_id ?? undefined,
        geostats: r.geostats ?? undefined,
        temporal: r.temporal,
        mapboxGlStyles: r.mapbox_gl_styles ?? undefined,
        containsOverlappingFeatures:
          r.contains_overlapping_features ?? undefined,
        rasterBandCount: r.raster_band_count ?? undefined,
        vectorGeometryType: r.vector_geometry_type ?? undefined,
        featureCount: r.feature_count ?? undefined,
        ai_best_label_column: r.ai_best_label_column ?? undefined,
        ai_best_category_column: r.ai_best_category_column ?? undefined,
        ai_best_numeric_column: r.ai_best_numeric_column ?? undefined,
        accessRestricted: Boolean(r.access_restricted),
        _trustedReportOverlayRead: true,
        _projectId: projectId,
        _isDraft: isDraft,
      }));
    } else {
      const projectFilter =
        projectId != null ? `and items.project_id = $3` : "";
      const params: unknown[] =
        projectId != null
          ? [stableIds, isDraft, projectId]
          : [stableIds, isDraft];
      const { rows } = await pool.query<OverlaySourceQueryRow>(
        `
      select distinct on (items.stable_id)
        items.id as "tableOfContentsItemId",
        items.stable_id as "stableId",
        coalesce(reporting_output.url, upstream.url) as "sourceUrl",
        coalesce(reporting_output.source_processing_job_key, jobs.job_key, upstream.job_key) as "sourceProcessingJobId",
        coalesce(reporting_output.id, upstream.output_id) as "outputId",
        sources.geostats as "geostats",
        sources.temporal as "temporal",
        layers.mapbox_gl_styles as "mapboxGlStyles",
        coalesce(reporting_output.contains_overlapping_features, upstream.contains_overlapping_features) as "containsOverlappingFeatures",
        sources.raster_band_count as "rasterBandCount",
        sources.vector_geometry_type as "vectorGeometryType",
        sources.feature_count as "featureCount",
        ai.best_label_column as "ai_best_label_column",
        ai.best_category_column as "ai_best_category_column",
        ai.best_numeric_column as "ai_best_numeric_column",
        false as "accessRestricted"
      from
        table_of_contents_items items
        join data_layers layers on layers.id = items.data_layer_id
        join data_sources sources on sources.id = layers.data_source_id
        left join lateral table_of_contents_items_reporting_output(items.*) as reporting_output on true
        left join lateral (
          select spj.job_key
          from source_processing_jobs spj
          where spj.data_source_id = sources.id
          order by spj.created_at desc
          limit 1
        ) jobs on true
        -- offset 0 keeps the gate a one-time filter, so the lookup only runs
        -- for items with neither an output nor a job.
        left join lateral (
          select *
          from reporting_ref_from_same_url_source(sources.id)
          where reporting_output.id is null and jobs.job_key is null
          offset 0
        ) upstream on true
        left join ai_data_analyst_notes ai on ai.data_source_id = sources.id
      where
        items.stable_id = ANY($1::text[]) and items.is_draft = $2
        ${projectFilter}
      order by
        items.stable_id,
        coalesce(reporting_output.id, upstream.output_id, 0) desc
      `,
        params,
      );
      overlaySourceRows = rows;
    }
    for (const row of overlaySourceRows) {
      // Untrusted jsonb; never surface a malformed stored document.
      row.temporal = isTemporalInfo(row.temporal) ? row.temporal : null;
      if (row.geostats) {
        stripUnnecessaryGeostatsFields(
          row.geostats,
          keepHistogram?.[row.stableId] ? true : false,
        );
      }
      if (
        row.vectorGeometryType &&
        row.geostats &&
        !isRasterInfo(row.geostats)
      ) {
        const layer = row.geostats.layers[0] as GeostatsLayer;
        if (layer) {
          const columnDetails = normalizeColumnDetails(layer.attributes);
          const columnNames = Object.keys(columnDetails);
          row.styleGroupByColumn = styleGroupByColumnForSource({
            geostats: row.geostats,
            mapboxGlStyles: row.mapboxGlStyles,
            vectorGeometryType: row.vectorGeometryType,
            columnNames: new Set(columnNames),
            rasterBandCount: row.rasterBandCount,
          });
          row.bestCategoryColumn =
            knownColumnName(columnDetails, row.ai_best_category_column) ||
            pickBestCategoryColumn(columnDetails, row.featureCount || 0);
          row.bestContinuousColumn =
            knownColumnName(columnDetails, row.ai_best_numeric_column) ||
            pickBestContinuousColumn(columnDetails, row.featureCount || 0);
          row.bestLabelColumn =
            knownColumnName(columnDetails, row.ai_best_label_column) ||
            pickBestLabelColumn(columnDetails, row.featureCount || 0);
          row.anyColumn = columnNames[0];
          row.hasOusDemographicsColumns =
            sourceHasOusDemographicsColumns(columnNames);
          delete row.ai_best_label_column;
          delete row.ai_best_category_column;
          delete row.ai_best_numeric_column;
        }
      } else if (
        row.rasterBandCount != null &&
        row.rasterBandCount >= 1 &&
        row.geostats
      ) {
        row.styleGroupByColumn = styleGroupByColumnForSource({
          geostats: row.geostats,
          mapboxGlStyles: row.mapboxGlStyles,
          vectorGeometryType: row.vectorGeometryType,
          columnNames: new Set(),
          rasterBandCount: row.rasterBandCount,
        });
      }
      results[row.stableId] = row;
    }
    for (const row of overlaySourceRows) {
      if (!row.sourceProcessingJobId) {
        throw new Error(
          `No source processing job id for overlay source: ${row.stableId}`,
        );
      }
    }
  }
  return results;
}

type OverlayRefTrustedRow = {
  table_of_contents_item_id: number;
  stable_id: string;
  source_url: string | null;
  source_processing_job_id: string | null;
  output_id: number | null;
  contains_overlapping_features: boolean | null;
  raster_band_count: number | null;
  vector_geometry_type: string | null;
};

function mapOverlayTrustedRowToPartial(
  r: OverlayRefTrustedRow,
): ReportOverlaySourcePartial {
  return {
    tableOfContentsItemId: r.table_of_contents_item_id,
    stableId: r.stable_id,
    sourceUrl: r.source_url ?? undefined,
    sourceProcessingJobId: r.source_processing_job_id ?? undefined,
    outputId: r.output_id ?? undefined,
    containsOverlappingFeatures: r.contains_overlapping_features ?? undefined,
    rasterBandCount: r.raster_band_count ?? undefined,
    vectorGeometryType: r.vector_geometry_type ?? undefined,
  };
}

async function getOverlaySourceRefsByStableIds(
  pool: Pool | PoolClient,
  stableIds: string[],
  isDraft: boolean,
  overlayOpts?: {
    projectId?: number;
    trustedTocRlsBypass?: boolean;
  },
): Promise<{
  [stableId: string]: ReportOverlaySourcePartial;
}> {
  const results: {
    [stableId: string]: ReportOverlaySourcePartial;
  } = {};

  if (stableIds.length === 0) {
    return results;
  }

  const projectId = overlayOpts?.projectId;
  const trustedBypass =
    overlayOpts?.trustedTocRlsBypass === true && projectId != null;

  let rows: ReportOverlaySourcePartial[];

  if (trustedBypass) {
    const { rows: trustedRows } = await pool.query<OverlayRefTrustedRow>(
      `
        select *
        from report_overlay_source_refs_by_stable_ids($1::integer, $2::text[], $3::boolean)
      `,
      [projectId, stableIds, isDraft],
    );
    rows = trustedRows.map(mapOverlayTrustedRowToPartial);
  } else {
    const projectFilter = projectId != null ? `and items.project_id = $3` : "";
    const params: unknown[] =
      projectId != null
        ? [stableIds, isDraft, projectId]
        : [stableIds, isDraft];
    const { rows: qrows } = await pool.query<ReportOverlaySourcePartial>(
      `
      select distinct on (items.stable_id)
        items.id as "tableOfContentsItemId",
        items.stable_id as "stableId",
        coalesce(reporting_output.url, upstream.url) as "sourceUrl",
        coalesce(reporting_output.source_processing_job_key, jobs.job_key, upstream.job_key) as "sourceProcessingJobId",
        coalesce(reporting_output.id, upstream.output_id) as "outputId",
        coalesce(reporting_output.contains_overlapping_features, upstream.contains_overlapping_features) as "containsOverlappingFeatures",
        sources.raster_band_count as "rasterBandCount",
        sources.vector_geometry_type as "vectorGeometryType"
      from
        table_of_contents_items items
        join data_layers layers on layers.id = items.data_layer_id
        join data_sources sources on sources.id = layers.data_source_id
        left join lateral table_of_contents_items_reporting_output(items.*) as reporting_output on true
        left join lateral (
          select spj.job_key
          from source_processing_jobs spj
          where spj.data_source_id = sources.id
          order by spj.created_at desc
          limit 1
        ) jobs on true
        -- offset 0 keeps the gate a one-time filter, so the lookup only runs
        -- for items with neither an output nor a job.
        left join lateral (
          select *
          from reporting_ref_from_same_url_source(sources.id)
          where reporting_output.id is null and jobs.job_key is null
          offset 0
        ) upstream on true
      where
        items.stable_id = ANY($1::text[]) and items.is_draft = $2
        ${projectFilter}
      order by
        items.stable_id,
        coalesce(reporting_output.id, upstream.output_id, 0) desc
    `,
      params,
    );
    rows = qrows;
  }

  for (const row of rows) {
    results[row.stableId] = row;
  }

  for (const stableId of stableIds) {
    const row = results[stableId];
    if (row && !row.sourceProcessingJobId) {
      throw new Error(
        `No source processing job id for overlay source: ${stableId}`,
      );
    }
  }

  return results;
}

async function getOverlaySourcesForDependencies(
  pool: Pool | PoolClient,
  dependencies: MetricDependency[],
  isDraft: boolean,
  overlayOpts?: {
    projectId?: number;
    trustedTocRlsBypass?: boolean;
  },
): Promise<{ [stableId: string]: ReportOverlaySourcePartial }> {
  const overlaySourceStableIds = Array.from(
    new Set(dependencies.filter((d) => d.stableId).map((d) => d.stableId!)),
  );

  const keepHistogram: { [stableId: string]: boolean } = {};
  for (const dependency of dependencies) {
    if (
      dependency.stableId &&
      ["raster_stats", "raster_overlay_area", "column_values"].includes(
        dependency.type,
      )
    ) {
      keepHistogram[dependency.stableId] = true;
    }
  }

  return await getOverlaySourcesByStableIds(
    pool,
    overlaySourceStableIds,
    isDraft,
    keepHistogram,
    overlayOpts,
  );
}

type DependencyResolutionErrorWire = {
  dependencyHash: string;
  stableId?: string;
  metricType: string;
  subjectType: string;
  message: string;
};

function metricDependencyRequiresProjectOverlaySource(
  dep: MetricDependency,
): boolean {
  return dep.type !== "total_area" && dep.type !== "distance_to_shore";
}

function buildOverlayResolutionFailureMessage(
  dependency: MetricDependency,
  isDraft: boolean,
  ref: ReportOverlaySourcePartial | undefined,
): string {
  const draftPart = isDraft ? "draft " : "published ";
  if (!dependency.stableId) {
    return `Metric type "${dependency.type}" requires a layer reference (stable id) in this project.`;
  }
  if (!ref) {
    return (
      `No ${draftPart}map layer in this project has stable id "${dependency.stableId}". ` +
      `This usually means report content was copied from another project or the layer was removed.`
    );
  }
  return `Layer "${dependency.stableId}" is in the ${draftPart}table of contents but has no reporting output URL or processing job.`;
}

function enrichReportDependencyResolutionErrorsWithCardIds(
  errors: DependencyResolutionErrorWire[],
  perCard: { cardId: number; dependencies: MetricDependency[] }[],
  overlaySourceUrls: { [stableId: string]: string },
): {
  dependencyHash: string;
  stableId?: string;
  metricType: string;
  subjectType: string;
  message: string;
  affectedCardIds: number[];
}[] {
  return errors.map((err) => {
    const affectedCardIds: number[] = [];
    for (const pc of perCard) {
      for (const dep of pc.dependencies) {
        if (
          hashMetricDependency(dep, overlaySourceUrls) === err.dependencyHash
        ) {
          if (!affectedCardIds.includes(pc.cardId)) {
            affectedCardIds.push(pc.cardId);
          }
        }
      }
    }
    return { ...err, affectedCardIds };
  });
}

async function createMetricsForDependencies(
  pool: Pool | PoolClient,
  dependencies: MetricDependency[],
  isDraft: boolean,
  projectId: number,
  fragments: string[],
  geogs: { id: number }[],
  preloadedOverlayRefs?: {
    [stableId: string]: ReportOverlaySourcePartial;
  },
  options?: {
    metricsPool?: Pool | PoolClient;
    trustedTocRlsBypass?: boolean;
  },
): Promise<{
  metrics: any[];
  hashes: string[];
  resolutionErrors: DependencyResolutionErrorWire[];
}> {
  const metrics: any[] = [];
  const hashSeen = new Set<string>();
  const resolutionErrors: DependencyResolutionErrorWire[] = [];
  const batchInputs: Array<{
    subjectFragmentId?: string;
    subjectGeographyId?: number;
    type: string;
    overlaySourceUrl?: string;
    parameters: any;
    sourceProcessingJobDependency?: string;
    projectId: number;
    dependencyHash: string;
  }> = [];

  const overlaySources =
    preloadedOverlayRefs ??
    (await getOverlaySourceRefsByStableIds(
      pool,
      Array.from(
        new Set(dependencies.filter((d) => d.stableId).map((d) => d.stableId!)),
      ),
      isDraft,
      {
        projectId,
        trustedTocRlsBypass: options?.trustedTocRlsBypass === true,
      },
    ));

  const overlaySourceUrls = {} as { [stableId: string]: string };
  for (const stableId in overlaySources) {
    if (overlaySources[stableId]?.sourceUrl) {
      overlaySourceUrls[stableId] = overlaySources[stableId].sourceUrl;
    }
  }

  for (const dependency of dependencies) {
    const dependencyHash = hashMetricDependency(dependency, overlaySourceUrls);
    if (hashSeen.has(dependencyHash)) {
      continue;
    }
    hashSeen.add(dependencyHash);

    if (metricDependencyRequiresProjectOverlaySource(dependency)) {
      const ref = dependency.stableId
        ? overlaySources[dependency.stableId]
        : undefined;
      const overlayUrl = ref?.sourceUrl;
      const jobDep = ref?.sourceProcessingJobId;
      if (!dependency.stableId || !ref || (!overlayUrl && !jobDep)) {
        resolutionErrors.push({
          dependencyHash,
          stableId: dependency.stableId,
          metricType: dependency.type,
          subjectType: dependency.subjectType,
          message: buildOverlayResolutionFailureMessage(
            dependency,
            isDraft,
            ref,
          ),
        });
        continue;
      }
    }

    if (dependency.subjectType === "fragments") {
      for (const fragment of fragments) {
        batchInputs.push({
          subjectFragmentId: fragment,
          type: dependency.type,
          parameters: dependency.parameters || {},
          projectId,
          dependencyHash,
          overlaySourceUrl: dependency.stableId
            ? overlaySources[dependency.stableId]?.sourceUrl
            : undefined,
          sourceProcessingJobDependency: dependency.stableId
            ? overlaySources[dependency.stableId]?.sourceProcessingJobId
            : undefined,
        });
      }
    } else if (dependency.subjectType === "geographies") {
      // Calculate metrics for all geographies in the project.
      for (const geography of geogs) {
        batchInputs.push({
          subjectGeographyId: geography.id,
          type: dependency.type,
          parameters: dependency.parameters || {},
          projectId,
          dependencyHash,
          overlaySourceUrl: dependency.stableId
            ? overlaySources[dependency.stableId]?.sourceUrl
            : undefined,
          sourceProcessingJobDependency: dependency.stableId
            ? overlaySources[dependency.stableId]?.sourceProcessingJobId
            : undefined,
        });
      }
    } else {
      throw new Error(`Unknown subject type: ${dependency.subjectType}`);
    }
  }

  if (batchInputs.length > 0) {
    const metricsPool = options?.metricsPool ?? pool;
    const batchMetrics = await getOrCreateSpatialMetricsBatch(
      metricsPool,
      batchInputs,
    );
    metrics.push(...batchMetrics);
  }
  return {
    metrics,
    hashes: Array.from(hashSeen),
    resolutionErrors,
  };
}

function stripUnnecessaryGeostatsFields(geostats: any, keepHistogram: boolean) {
  if (geostats && "layers" in geostats && Array.isArray(geostats.layers)) {
    const layer = geostats.layers[0];
    if (layer && "attributes" in layer && Array.isArray(layer.attributes)) {
      for (const attribute of layer.attributes) {
        if (attribute && "stats" in attribute) {
          delete attribute.stats.equalInterval;
          delete attribute.stats.naturalBreaks;
          delete attribute.stats.quantiles;
          delete attribute.stats.geometricInterval;
          delete attribute.stats.standardDeviations;
          if (!keepHistogram) {
            delete attribute.stats.histogram;
          }
        }
      }
    }
  } else if (isRasterInfo(geostats)) {
    delete geostats.metadata;
    for (const band of geostats.bands) {
      delete band.metadata;
      if (band.stats) {
        if (band.stats.equalInterval) {
          band.stats.equalInterval = undefined as any;
        }
        if (band.stats.naturalBreaks) {
          band.stats.naturalBreaks = undefined as any;
        }
        if (band.stats.quantiles) {
          band.stats.quantiles = undefined as any;
        }
        if (band.stats.geometricInterval) {
          band.stats.geometricInterval = undefined as any;
        }
        if (band.stats.standardDeviations) {
          band.stats.standardDeviations = undefined as any;
        }
        if (band.stats.categories) {
          band.stats.categories = undefined as any;
        }
      }
    }
  } else {
    console.warn("geostats is not an object or layers is not an array");
    console.log("found instead", geostats);
  }
}

async function isDraftReport(
  reportId: number,
  projectId: number,
  pool: Pool | PoolClient,
) {
  const { rows: reportRows } = await pool.query<{ is_draft: boolean }>(
    `
      select exists(
        select 1
        from reports r
        where r.id = $1
          and r.project_id = $2
          and r.version = 0
      ) as is_draft
    `,
    [reportId, projectId],
  );
  return reportRows[0]?.is_draft === true;
}

function booleanFromIfArgument(
  value: ValueNode,
  variableValues: Record<string, unknown>,
): boolean {
  if (value.kind === "BooleanValue") {
    return value.value;
  }
  if (value.kind === "Variable") {
    return variableValues[value.name.value] === true;
  }
  return false;
}

/** Respects @skip / @include on a field, spread, or fragment definition. */
function directivesAllowSelection(
  directives: readonly DirectiveNode[] | undefined,
  variableValues: Record<string, unknown>,
): boolean {
  if (!directives?.length) {
    return true;
  }
  let skip: boolean | undefined;
  let include: boolean | undefined;
  for (const d of directives) {
    if (d.name.value === "skip") {
      const arg = d.arguments?.find((a) => a.name.value === "if");
      if (arg) {
        skip = booleanFromIfArgument(arg.value, variableValues);
      }
    } else if (d.name.value === "include") {
      const arg = d.arguments?.find((a) => a.name.value === "if");
      if (arg) {
        include = booleanFromIfArgument(arg.value, variableValues);
      }
    }
  }
  if (skip === true) {
    return false;
  }
  if (include === false) {
    return false;
  }
  return true;
}

/**
 * True if the client asked for `fieldName` on each list element of this field
 * (e.g. ReportOverlaySource fields under reportingLayers). Does not recurse
 * into nested fields — only the selection set that belongs to the list item type.
 */
function selectionSetRequestsTopLevelField(
  selectionSet: SelectionSetNode | undefined | null,
  fieldName: string,
  fragments: GraphQLResolveInfo["fragments"],
  variableValues: Record<string, unknown>,
  visitedFragments: Set<string>,
): boolean {
  if (!selectionSet?.selections.length) {
    return false;
  }
  for (const sel of selectionSet.selections) {
    if (!directivesAllowSelection(sel.directives, variableValues)) {
      continue;
    }
    if (sel.kind === "Field") {
      if (sel.name.value === fieldName) {
        return true;
      }
    } else if (sel.kind === "FragmentSpread") {
      const name = sel.name.value;
      if (visitedFragments.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag || !directivesAllowSelection(frag.directives, variableValues)) {
        continue;
      }
      visitedFragments.add(name);
      if (
        selectionSetRequestsTopLevelField(
          frag.selectionSet,
          fieldName,
          fragments,
          variableValues,
          visitedFragments,
        )
      ) {
        return true;
      }
    } else if (sel.kind === "InlineFragment") {
      if (
        selectionSetRequestsTopLevelField(
          sel.selectionSet,
          fieldName,
          fragments,
          variableValues,
          visitedFragments,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function resolveInfoRequestsTopLevelField(
  info: GraphQLResolveInfo,
  fieldName: string,
): boolean {
  const variableValues = info.variableValues ?? {};
  for (const node of info.fieldNodes) {
    if (
      selectionSetRequestsTopLevelField(
        node.selectionSet,
        fieldName,
        info.fragments,
        variableValues,
        new Set(),
      )
    ) {
      return true;
    }
  }
  return false;
}

