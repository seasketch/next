/* eslint-disable i18next/no-literal-string */
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { formElements } from "./config";
import {
  findImageInsertTarget,
  imageFilesFromList,
  insertImageDataURL,
  isImageFile,
} from "./surveyImageDropPlugin";

function makeFile(name: string, type: string): File {
  return new File(["img"], name, { type });
}

describe("isImageFile", () => {
  it("accepts image MIME types", () => {
    expect(isImageFile(makeFile("legend.png", "image/png"))).toBe(true);
  });

  it("accepts image extensions when the MIME type is empty", () => {
    expect(isImageFile(makeFile("legend.PNG", ""))).toBe(true);
  });

  it("rejects non-image files", () => {
    expect(isImageFile(makeFile("notes.txt", "text/plain"))).toBe(false);
  });
});

describe("imageFilesFromList", () => {
  it("returns an empty list for null, undefined, and empty input", () => {
    expect(imageFilesFromList(null)).toEqual([]);
    expect(imageFilesFromList(undefined)).toEqual([]);
    expect(imageFilesFromList([])).toEqual([]);
  });

  it("keeps only image files", () => {
    const image = makeFile("legend.png", "image/png");
    const text = makeFile("notes.txt", "text/plain");
    expect(imageFilesFromList([text, image])).toEqual([image]);
  });
});

describe("findImageInsertTarget", () => {
  it("inserts into a question body paragraph", () => {
    const schema = formElements.questions.schema;
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "question",
          content: [{ type: "text", text: "Where do you fish?" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Reference the legend below." }],
        },
      ],
    });
    const state = EditorState.create({ schema, doc });
    const paragraphPos = doc.child(0).nodeSize + 1;
    expect(findImageInsertTarget(state, paragraphPos)).toEqual({
      kind: "inline",
      pos: paragraphPos,
    });
  });

  it("creates a paragraph after a question that has no body yet", () => {
    const schema = formElements.questions.schema;
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "question",
          content: [{ type: "text", text: "Where do you fish?" }],
        },
      ],
    });
    const state = EditorState.create({ schema, doc });
    expect(findImageInsertTarget(state, 2)).toEqual({
      kind: "paragraph",
      pos: doc.child(0).nodeSize,
    });
  });

  it("moves a drop on the question heading into the following paragraph", () => {
    const schema = formElements.questions.schema;
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "question",
          content: [{ type: "text", text: "Where do you fish?" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Reference the legend below." }],
        },
      ],
    });
    const state = EditorState.create({ schema, doc });
    expect(findImageInsertTarget(state, 2)).toEqual({
      kind: "inline",
      pos: doc.child(0).nodeSize + 1,
    });
  });
});

describe("insertImageDataURL", () => {
  it("inserts a data-URL image into the survey question body", () => {
    const schema = formElements.questions.schema;
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "question",
          content: [{ type: "text", text: "Where do you fish?" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Reference the legend below." }],
        },
      ],
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, {
      state: EditorState.create({ schema, doc }),
    });
    const paragraphPos = doc.child(0).nodeSize + 1;
    const inserted = insertImageDataURL(
      view,
      "data:image/png;base64,aaa",
      "legend",
      paragraphPos
    );
    expect(inserted).toBe(true);
    const paragraph = view.state.doc.child(1);
    expect(paragraph.child(0).type.name).toBe("image");
    expect(paragraph.child(0).attrs.src).toBe("data:image/png;base64,aaa");
    expect(root.querySelector("img")).not.toBeNull();
    view.destroy();
    root.remove();
  });
});
