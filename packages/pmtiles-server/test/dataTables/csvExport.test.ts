import { describe, expect, it } from "vitest";
import { AsyncBuffer } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { csvCell, parquetToCsv } from "../../src/dataTables/csvExport";

function asyncBufferFromArrayBuffer(buffer: ArrayBuffer): AsyncBuffer {
  return {
    byteLength: buffer.byteLength,
    slice: (start: number, end?: number) => buffer.slice(start, end),
  };
}

describe("csvCell", () => {
  it("quotes commas, quotes, and newlines and leaves empty cells empty", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell("kelp")).toBe("kelp");
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(1.5)).toBe("1.5");
    expect(csvCell(true)).toBe("true");
  });
});

describe("parquetToCsv", () => {
  it("exports source columns and skips derived when columns", async () => {
    const buffer = parquetWriteBuffer({
      columnData: [
        { name: "site", data: ["A", "B, C"], type: "STRING" },
        { name: "count", data: [2, null], type: "DOUBLE" },
        { name: "notes", data: ['has "quotes"', "plain"], type: "STRING" },
        {
          name: "_when_start",
          data: [1n, 2n],
          type: "INT64",
        },
        {
          name: "_when_end",
          data: [3n, 4n],
          type: "INT64",
        },
      ],
    });
    const csv = await parquetToCsv(asyncBufferFromArrayBuffer(buffer));
    expect(csv).toBe(
      'site,count,notes\nA,2,"has ""quotes"""\n"B, C",,plain\n',
    );
  });
});
