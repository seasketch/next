import mapboxgl from "mapbox-gl";
import createDecorativeMap from "./createDecorativeMap";

jest.mock("mapbox-gl", () => ({
  __esModule: true,
  default: { Map: jest.fn() },
}));

const MapConstructor = mapboxgl.Map as unknown as jest.Mock;

/** What the real constructor leaves in the container before it throws. */
function addMapElements(container: HTMLElement) {
  container.classList.add("mapboxgl-map");
  const canvasContainer = document.createElement("div");
  canvasContainer.className = "mapboxgl-canvas-container";
  const canvas = document.createElement("canvas");
  canvas.className = "mapboxgl-canvas";
  canvasContainer.appendChild(canvas);
  container.appendChild(canvasContainer);
}

describe("createDecorativeMap", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    MapConstructor.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  test("returns the map when the constructor succeeds", () => {
    const map = { remove: jest.fn() };
    MapConstructor.mockImplementation(() => map);
    const options = { container, zoom: 2 };

    expect(createDecorativeMap(options)).toBe(map);
    expect(MapConstructor).toHaveBeenCalledWith(options);
  });

  test("returns null and empties the container when WebGL is unavailable", () => {
    const existing = document.createElement("span");
    container.appendChild(existing);
    MapConstructor.mockImplementation((options: { container: HTMLElement }) => {
      addMapElements(options.container);
      throw new Error("Failed to initialize WebGL.");
    });

    expect(createDecorativeMap({ container })).toBeNull();
    expect(container.querySelector(".mapboxgl-canvas")).toBeNull();
    expect(container.classList.contains("mapboxgl-map")).toBe(false);
    expect(Array.from(container.childNodes)).toEqual([existing]);
  });

  test("rethrows errors that are not about WebGL", () => {
    MapConstructor.mockImplementation(() => {
      throw new Error("Container 'map' not found.");
    });

    expect(() => createDecorativeMap({ container })).toThrow(
      "Container 'map' not found."
    );
  });
});
