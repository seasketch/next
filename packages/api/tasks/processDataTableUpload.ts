import { Helpers } from "graphile-worker";
import AWS from "aws-sdk";
import { extractHostedTilesUuid } from "../src/tilesAcl/writeProjectAclDoc";

interface DataTablesHandlerRequest {
  taskId: string;
  uploadId: string;
  objectKey: string;
  /** Project slug; first path segment of the R2 key. */
  slug: string;
  /** Parent layer hosted-tiles UUID; R2 key prefix for ACL classification. */
  sourceUuid: string;
  skipLoggingProgress?: boolean;
}

const client = new AWS.Lambda({
  region: process.env.AWS_REGION || "us-west-2",
  httpOptions: { timeout: 60000 * 5.5 },
});

export async function runDataTablesLambda(event: DataTablesHandlerRequest) {
  if (process.env.DATA_TABLES_LAMBDA_DEV_HANDLER) {
    const url = process.env.DATA_TABLES_LAMBDA_DEV_HANDLER;
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify(event),
      headers: { "Content-Type": "application/json" },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `Data tables dev handler HTTP ${response.status}: ${text.slice(0, 500)}`,
      );
    }
    const data = JSON.parse(text);
    if (data && data.error) {
      throw new Error(data.error);
    }
    return data;
  }
  if (process.env.DATA_TABLES_HANDLER_LAMBDA_ARN) {
    // The production lambda can only reach the production RDS instance. When
    // this API runs against any other database, tell the lambda not to write
    // progress updates (they would go to the wrong DB).
    const apiUsesProductionDb =
      !!process.env.PGHOST && /rds\.amazonaws\.com/.test(process.env.PGHOST);
    await client
      .invoke({
        InvocationType: "Event",
        FunctionName: process.env.DATA_TABLES_HANDLER_LAMBDA_ARN,
        Payload: JSON.stringify({
          ...event,
          skipLoggingProgress: !apiUsesProductionDb,
        }),
      })
      .promise();
    return;
  }
  throw new Error(
    "Neither DATA_TABLES_HANDLER_LAMBDA_ARN nor DATA_TABLES_LAMBDA_DEV_HANDLER are defined. " +
      "For local dev, run `npm run dev` in packages/data-tables-handler and set " +
      "DATA_TABLES_LAMBDA_DEV_HANDLER=http://localhost:3006 on the API server.",
  );
}

export default async function processDataTableUpload(
  payload: { jobId: string },
  helpers: Helpers,
) {
  const { jobId } = payload;
  helpers.logger.info(`Handling data table upload: ${jobId}`);
  await helpers.withPgClient(async (client) => {
    const timeoutQ = await client.query(
      `select
         (
           odtu.organism_config is not null
           or odtu.processing_options->>'kind' in ('compile_v2', 'taxon_source')
         ) as is_long_running
       from overlay_data_table_uploads odtu
       where odtu.project_background_job_id = $1
       limit 1`,
      [jobId],
    );
    // Organism enrichment and v2 compiles batch Wikidata SPARQL, WoRMS, and
    // iNat id fetches. Leave 15 minutes for large class tables.
    const timeoutInterval = timeoutQ.rows[0]?.is_long_running
      ? "15 minutes"
      : "60 seconds";
    await client.query(
      `update project_background_jobs set progress_message = 'processing', state = 'running', started_at = now(), timeout_at = timezone('utc', now()) + $2::interval where id = $1`,
      [jobId, timeoutInterval],
    );
    const q = await client.query(
      `select
        odtu.id as upload_id,
        odtu.id || '/' || odtu.filename as object_key,
        p.slug,
        ds.url as data_source_url
      from overlay_data_table_uploads odtu
      join project_background_jobs pbj on pbj.id = odtu.project_background_job_id
      join projects p on p.id = pbj.project_id
      join table_of_contents_items toc on toc.id = odtu.table_of_contents_item_id
      join data_layers dl on dl.id = toc.data_layer_id
      join data_sources ds on ds.id = dl.data_source_id
      where odtu.project_background_job_id = $1
      limit 1`,
      [jobId],
    );
    if (!q.rows[0]) {
      throw new Error("Could not find upload for job " + jobId);
    }
    const sourceUuid = extractHostedTilesUuid(q.rows[0].data_source_url);
    if (!sourceUuid) {
      const message =
        "Parent layer has no hosted tiles UUID; data tables must be stored under the layer path for ACL";
      await client.query(`select fail_overlay_data_table_upload($1, $2)`, [
        jobId,
        message,
      ]);
      throw new Error(message);
    }
    try {
      await runDataTablesLambda({
        taskId: jobId,
        uploadId: q.rows[0].upload_id,
        objectKey: q.rows[0].object_key,
        slug: q.rows[0].slug,
        sourceUuid,
      });
    } catch (e) {
      if (process.env.DATA_TABLES_LAMBDA_DEV_HANDLER) {
        await client.query(`select fail_overlay_data_table_upload($1, $2)`, [
          jobId,
          (e as Error).message,
        ]);
      } else {
        await client.query(`select fail_overlay_data_table_upload($1, $2)`, [
          jobId,
          "Lambda invocation failure",
        ]);
      }
    }
  });
}
