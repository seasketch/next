import { Helpers } from "graphile-worker";
import { PoolClient } from "pg";

async function useUploadsOrigin(client: PoolClient) {
  const base = process.env.UPLOADS_BASE_URL;
  if (!base) return;
  await client.query(`select set_config('seasketch.uploads_base_url', $1, true)`, [
    base.replace(/\/$/, ""),
  ]);
}

export default async function processDataTableUploadOutputs(
  payload: {
    jobId: string;
    data: {
      uploadId: string;
      name?: string;
      joinColumn?: string;
      overlayJoinColumn?: string;
      rowCount?: number;
      parquetRemote?: string;
      columnStatsRemote?: string;
      sourceParquetRemote?: string;
      sourceCsvFilename?: string | null;
      temporal?: unknown;
      nodataValues?: unknown;
      organism?: unknown;
    };
  },
  helpers: Helpers,
) {
  const { jobId, data } = payload;
  helpers.logger.info(`Completing data table upload: ${jobId}`);
  await helpers.withPgClient(async (client) => {
    // set_config(..., is_local) lasts only for the current transaction, and
    // each query autocommits. Keep the uploads origin and the completion
    // write in one transaction or parquet_url falls back to production.
    await client.query("begin");
    try {
      await useUploadsOrigin(client);
      if (data?.organism) {
        if (!data.parquetRemote || !data.columnStatsRemote) {
          // Rolling-deploy compatibility with the pre-clustering handler,
          // which writes sidecars beside the table's existing parquet.
          await client.query(
            `select complete_overlay_data_table_organism_reprocess($1, $2::jsonb)`,
            [jobId, JSON.stringify(data.organism)],
          );
        } else {
          await client.query(
            `select complete_overlay_data_table_organism_reprocess($1, $2::jsonb, $3, $4, $5)`,
            [
              jobId,
              JSON.stringify(data.organism),
              data.parquetRemote,
              data.columnStatsRemote,
              data.sourceParquetRemote ?? null,
            ],
          );
        }
      } else if (!data?.parquetRemote || !data?.columnStatsRemote) {
        await client.query(`select fail_overlay_data_table_upload($1, $2)`, [
          jobId,
          "Missing output artifacts from processor",
        ]);
      } else {
        await client.query(
          `select complete_overlay_data_table_upload($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)`,
          [
            jobId,
            data.name,
            data.joinColumn,
            data.overlayJoinColumn,
            data.rowCount,
            data.parquetRemote,
            data.columnStatsRemote,
            data.temporal ? JSON.stringify(data.temporal) : null,
            data.nodataValues != null
              ? JSON.stringify(data.nodataValues)
              : null,
            data.sourceParquetRemote ?? null,
            data.sourceCsvFilename === undefined ? null : data.sourceCsvFilename,
          ],
        );
      }
      await client.query("commit");
    } catch (e) {
      await client.query("rollback");
      await client.query(`select fail_overlay_data_table_upload($1, $2)`, [
        jobId,
        (e as Error).message,
      ]);
    }
  });
}
