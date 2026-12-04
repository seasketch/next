import {
  AsyncBuffer,
  FileMetaData,
  parquetMetadataAsync,
  parquetReadObjects,
  parquetSchema,
} from "hyparquet";
import { openR2File } from "./engine/asyncBuffer";
import { isHiddenWhenColumn } from "./params";

/** Original upload, stored beside data.parquet by the data-tables handler. */
const SOURCE_CSV_KEY = "source.csv";

/**
 * Format one cell for RFC 4180 CSV. Null and undefined become empty fields.
 * Derived timestamp columns are omitted by the caller, not here.
 */
export function csvCell(value: unknown): string {
  if (value == null) return "";
  let text: string;
  if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? "" : value.toISOString();
  } else if (typeof value === "bigint") {
    text = value.toString();
  } else if (typeof value === "number") {
    text = Number.isFinite(value) ? String(value) : "";
  } else if (typeof value === "boolean") {
    text = value ? "true" : "false";
  } else if (typeof value === "string") {
    text = value;
  } else if (value instanceof Uint8Array) {
    text = "";
  } else {
    text = JSON.stringify(value);
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Top-level columns in file order, without SeaSketch `_when_*` columns. */
export function csvColumns(metadata: FileMetaData): string[] {
  const names = parquetSchema(metadata).children.map(
    (child) => child.element.name,
  );
  const visible = names.filter((name) => !isHiddenWhenColumn(name));
  return visible.length > 0 ? visible : names;
}

/**
 * CSV text for a parquet file. One row group is materialized at a time.
 * Does not include a UTF-8 BOM; the download response adds that for Excel.
 */
export async function parquetToCsv(file: AsyncBuffer): Promise<string> {
  const parts: string[] = [];
  await writeParquetCsv(file, (chunk) => {
    parts.push(chunk);
  });
  return parts.join("");
}

export function parquetCsvStream(file: AsyncBuffer): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode("\uFEFF"));
        await writeParquetCsv(file, (chunk) => {
          controller.enqueue(encoder.encode(chunk));
        });
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

async function writeParquetCsv(
  file: AsyncBuffer,
  write: (chunk: string) => void,
): Promise<void> {
  const metadata = await parquetMetadataAsync(file);
  const columns = csvColumns(metadata);
  write(`${columns.map((name) => csvCell(name)).join(",")}\n`);
  let rowStart = 0;
  for (const group of metadata.row_groups) {
    const count = Number(group.num_rows);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("Parquet row group has an invalid row count");
    }
    const rowEnd = rowStart + count;
    if (count > 0) {
      const rows = await parquetReadObjects({
        file,
        metadata,
        columns,
        rowStart,
        rowEnd,
      });
      let chunk = "";
      for (const row of rows) {
        const record = row as Record<string, unknown>;
        chunk += `${columns.map((name) => csvCell(record[name])).join(",")}\n`;
      }
      if (chunk) write(chunk);
    }
    rowStart = rowEnd;
  }
}

function safeDownloadFilename(value: string): string {
  const cleaned = value.replace(/[\r\n"]/g, "_").replace(/[/\\]/g, "-").trim();
  return cleaned || "data.csv";
}

/**
 * Download the original uploaded CSV when the handler stored one.
 * Tables uploaded before that file was kept export source.parquet (or
 * data.parquet) as CSV, skipping derived `_when_*` columns.
 */
export async function handleDataTableCsv(
  request: Request,
  env: Env,
  tablePath: string,
): Promise<Response> {
  const url = new URL(request.url);
  const download = safeDownloadFilename(
    url.searchParams.get("download") || "data.csv",
  );
  const disposition = `attachment; filename="${download}"`;

  const original = await env.TILES_BUCKET.get(`${tablePath}/${SOURCE_CSV_KEY}`);
  if (original) {
    const headers = new Headers();
    original.writeHttpMetadata(headers);
    headers.set("Content-Type", headers.get("Content-Type") || "text/csv");
    headers.set("Content-Disposition", disposition);
    headers.set("Content-Length", String(original.size));
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", "private, max-age=3600");
    return new Response(original.body, { headers });
  }

  const source =
    (await openR2File({
      bucket: env.TILES_BUCKET,
      key: `${tablePath}/source.parquet`,
    })) ??
    (await openR2File({
      bucket: env.TILES_BUCKET,
      key: `${tablePath}/data.parquet`,
    }));
  if (!source) {
    return new Response("No data table found", {
      status: 404,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(parquetCsvStream(source.buffer), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": disposition,
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
