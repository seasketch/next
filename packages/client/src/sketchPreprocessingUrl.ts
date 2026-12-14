// Custom domain for the sketch-preprocessing-worker. Some institutional
// networks block *.workers.dev, which made clipping fail with "Failed to
// fetch". The Worker still answers on its workers.dev hostname for clients
// that were built before this domain existed.
const deployedOrigin = "https://clipping.seasketch.org";

/**
 * Clip and warm-cache endpoint. `npm run dev` sets
 * REACT_APP_SKETCH_PREPROCESSING_URL to the local Worker. Unset, the client
 * keeps the deployed Worker.
 */
export function sketchPreprocessingUrl(path: "clip" | "warm-cache"): string {
  const base = (
    process.env.REACT_APP_SKETCH_PREPROCESSING_URL || deployedOrigin
  ).replace(/\/$/, "");
  return `${base}/${path}`;
}
