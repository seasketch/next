import { isExpression } from "./utils";
import { isCircleLayer } from "../../admin/data/styleEditor/visualizationTypes";
import { isSketchClassLayerState } from "../MapContextManager";

describe("defensive type guards", () => {
  const nonObjects: unknown[] = [null, undefined, 0, 42, "", "circle", true, false, []];

  describe("isExpression", () => {
    it("rejects null, undefined, primitives, and empty/non-string arrays", () => {
      for (const value of [...nonObjects, {}, [123], [null]]) {
        expect(isExpression(value)).toBe(false);
      }
    });

    it("accepts a valid Mapbox expression array", () => {
      expect(isExpression(["get", "value"])).toBe(true);
    });
  });

  describe("isCircleLayer", () => {
    it("rejects null, undefined, primitives, and non-circle layers without throwing", () => {
      for (const value of [...nonObjects, {}, { type: "fill" }, { type: 123 }]) {
        expect(() => isCircleLayer(value)).not.toThrow();
        expect(isCircleLayer(value)).toBe(false);
      }
    });

    it("accepts a circle layer", () => {
      expect(isCircleLayer({ id: "pts", type: "circle" })).toBe(true);
    });
  });

  describe("isSketchClassLayerState", () => {
    it("rejects null, undefined, primitives, and unrelated objects without throwing", () => {
      for (const value of [...nonObjects, {}, { id: "abc" }]) {
        expect(() => isSketchClassLayerState(value)).not.toThrow();
        expect(isSketchClassLayerState(value)).toBe(false);
      }
    });

    it("accepts an object carrying sketchClassId", () => {
      expect(isSketchClassLayerState({ sketchClassId: 7 })).toBe(true);
    });
  });
});
