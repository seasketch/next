import mapboxgl from "mapbox-gl";
import { mapLoadFailureKind } from "../useMapboxStyle";

/**
 * Creates a map that its page can do without, such as the homepage globe.
 *
 * mapbox-gl throws from the Map constructor when the browser cannot provide a
 * WebGL 2 context. Thrown from an effect, that error unmounts the whole page.
 * Returns null in that case, with the container left as it was found. Any
 * other error is rethrown.
 */
export default function createDecorativeMap(
  options: mapboxgl.MapboxOptions
): mapboxgl.Map | null {
  const container =
    typeof options.container === "string"
      ? document.getElementById(options.container)
      : options.container;
  const existingChildren = new Set<ChildNode>(
    container ? Array.from(container.childNodes) : []
  );
  try {
    return new mapboxgl.Map(options);
  } catch (e) {
    if (mapLoadFailureKind(e) !== "webgl") {
      throw e;
    }
    if (container) {
      // The constructor adds a focusable canvas and control containers before
      // it finds out that there is no WebGL context.
      for (const child of Array.from(container.childNodes)) {
        if (!existingChildren.has(child)) {
          container.removeChild(child);
        }
      }
      container.classList.remove("mapboxgl-map");
    }
    return null;
  }
}
