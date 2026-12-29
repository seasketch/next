/* eslint-disable i18next/no-literal-string */
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { formElements } from "./config";
import {
  findImageInsertTarget,
  imageFilesFromList,
  insertImageDataURL,
  insertImageFiles,
  isImageFile,
  shouldInlineSurveyImage,
  SURVEY_INLINE_IMAGE_MAX_BYTES,
} from "./surveyImageDropPlugin";

function makeFile(name: string, type: string, size = 3): File {
  return new File([new Uint8Array(size)], name, { type });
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

describe("shouldInlineSurveyImage", () => {
  it("uses an 8 KiB inline threshold", () => {
    expect(SURVEY_INLINE_IMAGE_MAX_BYTES).toBe(8 * 1024);
  });

  it("keeps images at or under the inline threshold as data URIs", () => {
    expect(
      shouldInlineSurveyImage(
        makeFile("tiny.png", "image/png", SURVEY_INLINE_IMAGE_MAX_BYTES)
      )
    ).toBe(true);
  });

  it("uploads images above the inline threshold", () => {
    expect(
      shouldInlineSurveyImage(
        makeFile("legend.png", "image/png", SURVEY_INLINE_IMAGE_MAX_BYTES + 1)
      )
    ).toBe(false);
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

describe("insertImageFiles", () => {
  function makeView() {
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
    return { view, root, paragraphPos: doc.child(0).nodeSize + 1 };
  }

  it("stores a small image as a data URI", async () => {
    const { view, root, paragraphPos } = makeView();
    const uploadFile = jest.fn();
    await insertImageFiles(
      view,
      [makeFile("tiny.png", "image/png", 16)],
      paragraphPos,
      { uploadFile }
    );
    expect(uploadFile).not.toHaveBeenCalled();
    expect(view.state.doc.child(1).child(0).attrs.src).toMatch(
      /^data:image\/png/
    );
    view.destroy();
    root.remove();
  });

  it("uploads a larger image through the provided uploader", async () => {
    const { view, root, paragraphPos } = makeView();
    const uploadFile = jest.fn(async () => "https://images.example/legend");
    await insertImageFiles(
      view,
      [
        makeFile(
          "legend.png",
          "image/png",
          SURVEY_INLINE_IMAGE_MAX_BYTES + 8
        ),
      ],
      paragraphPos,
      { uploadFile }
    );
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(view.state.doc.child(1).child(0).attrs.src).toBe(
      "https://images.example/legend"
    );
    view.destroy();
    root.remove();
  });
});
