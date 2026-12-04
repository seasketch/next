function safeDownloadStem(name: string): string {
  return name.replace(/[/\\?%*:|"<>]/g, "-").trim() || "data";
}

export function parquetDownloadFilename(name: string, version: number): string {
  // eslint-disable-next-line i18next/no-literal-string -- download filename
  return `${safeDownloadStem(name)}_v${version}.parquet`;
}

export function csvDownloadFilename(name: string, version: number): string {
  // eslint-disable-next-line i18next/no-literal-string -- download filename
  return `${safeDownloadStem(name)}_v${version}.csv`;
}

export function withDownloadParam(fileUrl: string, filename: string): string {
  try {
    const url = new URL(fileUrl);
    url.searchParams.set("download", filename);
    return url.toString();
  } catch {
    return fileUrl;
  }
}

/**
 * Stored original upload, written beside data.parquet under the uploaded
 * filename. Missing for tables uploaded before that file was kept.
 */
export function sourceCsvUrlFromParquetUrl(
  parquetUrl: string,
  filename: string
): string | null {
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    filename.includes("..") ||
    /[\\/]/.test(filename)
  ) {
    return null;
  }
  try {
    const url = new URL(parquetUrl);
    if (!url.pathname.endsWith("/data.parquet")) return null;
    const parts = url.pathname.split("/");
    parts[parts.length - 1] = filename;
    url.pathname = parts.join("/");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}
