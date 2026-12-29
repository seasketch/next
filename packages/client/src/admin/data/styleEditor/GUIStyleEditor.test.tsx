/* eslint-disable i18next/no-literal-string */
import { fireEvent, render, screen } from "@testing-library/react";
import GUIStyleEditor from "./GUIStyleEditor";

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as any).ResizeObserver = ResizeObserverMock;
if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = () => false;
}
if (!HTMLElement.prototype.releasePointerCapture) {
  HTMLElement.prototype.releasePointerCapture = () => {};
}
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
  Trans: ({ children }: { children?: unknown }) => children || null,
}));

jest.mock("../../../components/useDialog", () => ({
  __esModule: true,
  default: () => ({ alert: async () => {}, confirm: async () => true }),
}));

function numericAttr(attribute: string, min: number, max: number) {
  return {
    attribute,
    type: "number" as const,
    count: 10,
    countDistinct: 2,
    min,
    max,
    values: { [String(min)]: 1, [String(max)]: 1 },
    stats: {
      avg: (min + max) / 2,
      histogram: [
        [min, 4],
        [max, 6],
      ] as [number, number][],
      naturalBreaks: { 7: [[min, 4], [max, null]] },
      equalInterval: {},
      quantiles: {},
      geometricInterval: {},
      standardDeviations: {},
    },
  };
}

const geostats = {
  geometry: "Polygon",
  bounds: [0, 0, 1, 1],
  attributes: [numericAttr("gridcode", 0, 6), numericAttr("Id", 1, 363)],
} as any;

function styleFor(attribute: string, min: number, max: number) {
  return JSON.stringify([
    {
      id: "fill",
      type: "fill",
      paint: {
        "fill-color": [
          "interpolate",
          ["linear"],
          ["get", attribute],
          min,
          "#000000",
          max,
          "#ffffff",
        ],
        "fill-opacity": 1,
      },
      metadata: { "s:palette": "interpolatePlasma" },
    },
    {
      id: "stroke",
      type: "line",
      paint: { "line-color": "#000000", "line-opacity": 1 },
    },
  ]);
}

function makeEditorRef(doc: { current: string }) {
  const view = {
    state: {
      doc: {
        toString: () => doc.current,
        get length() {
          return doc.current.length;
        },
      },
    },
    dispatch: ({ changes }: { changes: { insert: string } }) => {
      doc.current = changes.insert;
    },
  };
  return { current: null as any, view };
}

async function chooseField(from: string, to: string) {
  const trigger = screen
    .getAllByRole("combobox")
    .find((el) => el.textContent?.includes(from));
  expect(trigger).toBeTruthy();
  fireEvent.pointerDown(trigger!, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
    pointerId: 1,
  });
  if (!screen.queryByRole("option", { name: new RegExp(`^${to}`) })) {
    trigger!.focus();
    fireEvent.keyDown(trigger!, { key: "ArrowDown" });
  }
  const option = await screen.findByRole("option", { name: new RegExp(`^${to}`) });
  fireEvent.pointerUp(option, {
    button: 0,
    pointerType: "mouse",
    pointerId: 1,
  });
}

function selectedField() {
  return screen
    .getAllByRole("combobox")
    .map((el) => el.textContent || "")
    .find((text) => text.includes("gridcode") || text.includes("Id"));
}

describe("GUIStyleEditor", () => {
  it("keeps the first Style using field selection when CodeMirror appears after mount", async () => {
    const doc = { current: styleFor("gridcode", 0, 6) };
    const editorRef = makeEditorRef(doc);

    render(
      <GUIStyleEditor
        editorRef={editorRef as any}
        style={doc.current}
        geostats={geostats}
      />
    );

    // CodeMirror often finishes creating its view after the GUI editor's first
    // render. The first field change is then the render that first sees it.
    editorRef.current = { view: editorRef.view };

    await chooseField("gridcode", "Id");

    expect(selectedField()).toContain("Id");
    expect(selectedField()).not.toContain("gridcode");
  });

  it("reloads the style from CodeMirror after undo or redo", async () => {
    const doc = { current: styleFor("gridcode", 0, 6) };
    const editorRef = makeEditorRef(doc);
    editorRef.current = { view: editorRef.view };

    const { rerender } = render(
      <GUIStyleEditor
        editorRef={editorRef as any}
        style={doc.current}
        geostats={geostats}
        undoRedoCounter={0}
      />
    );

    await chooseField("gridcode", "Id");
    expect(selectedField()).toContain("Id");

    doc.current = styleFor("gridcode", 0, 6);
    rerender(
      <GUIStyleEditor
        editorRef={editorRef as any}
        style={doc.current}
        geostats={geostats}
        undoRedoCounter={1}
      />
    );

    expect(selectedField()).toContain("gridcode");
  });
});
