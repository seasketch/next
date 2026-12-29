/* eslint-disable i18next/no-literal-string */
import {
  DOMParser,
  DOMSerializer,
  Fragment,
  Node,
  Slice,
} from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { formElements } from "./config";
import surveyImageDropPlugin, {
  findImageInsertTarget,
  imageFilesFromList,
  insertImageFiles,
  isImageFile,
  replaceSurveyImage,
  shouldInlineSurveyImage,
  SURVEY_IMAGE_UPLOAD_MAX_BYTES,
  SURVEY_INLINE_IMAGE_MAX_BYTES,
  SurveyImageUploadFn,
} from "./surveyImageDropPlugin";
import { SurveyImageUploadMessages } from "./useSurveyImageUploadMessages";

const messages: SurveyImageUploadMessages = {
  uploading: (filename) => `Uploading ${filename}`,
  cancelUpload: "Cancel upload",
  tryAgain: "Try again",
  remove: "Remove",
  keepOriginal: "Keep original image",
  tooLarge: (megabytes) => `Too large: ${megabytes} MB`,
  unsupportedFormat: "Unsupported format",
  offline: "Check your connection",
  failed: "Upload failed",
};
const getMessages = () => messages;

/** Larger than both the old 32 KiB cutoff and the current 8 KiB cutoff. */
const LEGACY_FIREFOX_DATA_URI =
  "data:image/png;base64," + "A".repeat(40 * 1024);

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

describe("uploading images", () => {
  const BODY = "Reference the legend below.";
  const HOSTED = "https://images.example/legend";
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let view: EditorView;
  let root: HTMLElement;

  beforeEach(() => {
    URL.createObjectURL = jest.fn(() => "blob:preview");
    URL.revokeObjectURL = jest.fn();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    view.destroy();
    root.remove();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    jest.restoreAllMocks();
  });

  /** Returns the position at the start of the body. */
  function setup(uploadFile?: SurveyImageUploadFn, body: object[] = []) {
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
          content: [...body, { type: "text", text: BODY }],
        },
      ],
    });
    root = document.createElement("div");
    document.body.appendChild(root);
    view = new EditorView(root, {
      state: EditorState.create({
        schema,
        doc,
        plugins: [surveyImageDropPlugin({ uploadFile, getMessages })],
      }),
    });
    return doc.child(0).nodeSize + 1;
  }

  /** An uploader whose requests are settled by the test. */
  function manualUploader() {
    const requests: {
      name: string;
      resolve: (src: string) => void;
      reject: (error: Error) => void;
      onProgress: (fraction: number | null) => void;
      signal: AbortSignal;
    }[] = [];
    const uploadFile: SurveyImageUploadFn = (file, options) =>
      new Promise((resolve, reject) => {
        requests.push({
          name: file.name,
          resolve,
          reject,
          onProgress: options!.onProgress!,
          signal: options!.signal!,
        });
      });
    return { requests, uploadFile };
  }

  const largeFile = (name = "legend.png", type = "image/png") =>
    makeFile(name, type, SURVEY_INLINE_IMAGE_MAX_BYTES + 8);
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const previews = () => root.querySelectorAll(".survey-image-upload");
  const alertText = () =>
    root.querySelector("[role=alert] .message")?.textContent;
  const button = (label: string) =>
    Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent === label || b.title === label
    );
  const bodyImages = () => {
    const srcs: string[] = [];
    view.state.doc.descendants((node) => {
      if (node.type.name === "image") {
        srcs.push(node.attrs.src);
      }
    });
    return srcs;
  };

  it("stores a small image as a data URI", async () => {
    const uploadFile = jest.fn();
    const pos = setup(uploadFile);
    await insertImageFiles(view, [makeFile("tiny.png", "image/png", 16)], pos);
    expect(uploadFile).not.toHaveBeenCalled();
    expect(bodyImages()[0]).toMatch(/^data:image\/png/);
  });

  it("previews the local file with progress, then swaps in the hosted image", async () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    const before = view.state.doc;
    const done = insertImageFiles(view, [largeFile()], pos);

    const progress = root.querySelector("[role=progressbar]")!;
    expect(root.querySelector("img")!.getAttribute("src")).toBe("blob:preview");
    expect(progress.hasAttribute("aria-valuenow")).toBe(false);
    requests[0].onProgress(0.42);
    expect(progress.getAttribute("aria-valuenow")).toBe("42");
    expect(progress.textContent).toContain("42%");
    requests[0].onProgress(null);
    expect(progress.hasAttribute("aria-valuenow")).toBe(false);
    expect(view.state.doc.eq(before)).toBe(true);

    requests[0].resolve(HOSTED);
    await done;
    expect(previews()).toHaveLength(0);
    expect(bodyImages()).toEqual([HOSTED]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("keeps its place when text before it is edited during the upload", async () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    const done = insertImageFiles(view, [largeFile()], pos + 9);
    view.dispatch(view.state.tr.insertText("Please ", pos));
    requests[0].resolve(HOSTED);
    await done;
    const body = view.state.doc.child(1);
    expect(body.child(0).text).toBe("Please Reference");
    expect(body.child(1).type.name).toBe("image");
  });

  it("keeps the dropped order when uploads finish out of order", async () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    const files = ["a.png", "b.png", "c.png"].map((name) => largeFile(name));
    const done = insertImageFiles(view, files, pos);
    expect(previews()).toHaveLength(3);
    for (const i of [1, 0, 2]) {
      requests[i].resolve(requests[i].name);
      await flush();
    }
    await done;
    expect(bodyImages()).toEqual(["a.png", "b.png", "c.png"]);
  });

  it("creates a paragraph for a question that has no body", async () => {
    const pos = setup(async () => HOSTED);
    view.dispatch(view.state.tr.delete(pos - 1, view.state.doc.content.size));
    await insertImageFiles(view, [largeFile()], 2);
    expect(view.state.doc.child(1).type.name).toBe("paragraph");
    expect(bodyImages()).toEqual([HOSTED]);
  });

  it("explains a failure beside the preview and can retry", async () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    void insertImageFiles(view, [largeFile()], pos);
    requests[0].reject(new Error("Request failed with status code 500"));
    await flush();
    expect(alertText()).toBe("Upload failed");
    expect(previews()).toHaveLength(1);

    button("Try again")!.click();
    expect(root.querySelector("[role=alert]")).toBeNull();
    requests[1].reject(new Error("Network Error"));
    await flush();
    expect(alertText()).toBe("Check your connection");

    button("Try again")!.click();
    requests[2].resolve(HOSTED);
    await flush();
    expect(bodyImages()).toEqual([HOSTED]);
    expect(previews()).toHaveLength(0);
  });

  it("rejects files the server would refuse, without offering a retry", async () => {
    const uploadFile = jest.fn();
    const pos = setup(uploadFile);
    const tooLarge = largeFile();
    Object.defineProperty(tooLarge, "size", {
      value: SURVEY_IMAGE_UPLOAD_MAX_BYTES,
    });
    await insertImageFiles(view, [tooLarge], pos);
    expect(alertText()).toBe("Too large: 10.0 MB");
    expect(button("Try again")).toBeUndefined();
    button("Remove")!.click();
    expect(previews()).toHaveLength(0);

    await insertImageFiles(view, [largeFile("a.heic", "image/heic")], pos);
    expect(alertText()).toBe("Unsupported format");
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("cancels an upload", async () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    const done = insertImageFiles(view, [largeFile()], pos);
    button("Cancel upload")!.click();
    expect(requests[0].signal.aborted).toBe(true);
    expect(previews()).toHaveLength(0);
    requests[0].resolve(HOSTED);
    await done;
    expect(bodyImages()).toEqual([]);
  });

  it("aborts uploads when the editor closes", () => {
    const { requests, uploadFile } = manualUploader();
    const pos = setup(uploadFile);
    void insertImageFiles(view, [largeFile()], pos);
    view.destroy();
    expect(requests[0].signal.aborted).toBe(true);
  });

  describe("replacing an image", () => {
    const original = {
      type: "image",
      attrs: { src: LEGACY_FIREFOX_DATA_URI, alt: "legend", title: null },
    };

    it("swaps the source and keeps the alt text", async () => {
      const { requests, uploadFile } = manualUploader();
      const pos = setup(uploadFile, [original]);
      const done = replaceSurveyImage(view, largeFile("new.png"), pos);
      const old = root.querySelector<HTMLElement>("img[alt=legend]")!;
      expect(old.style.display).toBe("none");
      expect(previews()).toHaveLength(1);
      requests[0].resolve(HOSTED);
      await done;
      expect(bodyImages()).toEqual([HOSTED]);
      expect(view.state.doc.child(1).child(0).attrs.alt).toBe("legend");
      expect(
        root.querySelector<HTMLElement>("img[alt=legend]")!.style.display
      ).toBe("");
    });

    it("can go back to the original after a failure", async () => {
      const { requests, uploadFile } = manualUploader();
      const pos = setup(uploadFile, [original]);
      void replaceSurveyImage(view, largeFile("new.png"), pos);
      requests[0].reject(new Error("Request failed with status code 500"));
      await flush();
      button("Keep original image")!.click();
      expect(previews()).toHaveLength(0);
      expect(bodyImages()).toEqual([LEGACY_FIREFOX_DATA_URI]);
      expect(
        root.querySelector<HTMLElement>("img[alt=legend]")!.style.display
      ).toBe("");
    });
  });
});

describe("legacy Firefox data URI images", () => {
  function legacyQuestionDocJSON() {
    return {
      type: "doc",
      content: [
        {
          type: "question",
          content: [{ type: "text", text: "Where do you fish?" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Reference the legend below." },
            {
              type: "image",
              attrs: {
                src: LEGACY_FIREFOX_DATA_URI,
                alt: "legend",
                title: null,
              },
            },
          ],
        },
      ],
    };
  }

  it("loads, serializes, and roundtrips a stored data URI larger than the inline threshold", () => {
    const schema = formElements.questions.schema;
    const doc = Node.fromJSON(schema, legacyQuestionDocJSON());
    expect(doc.child(1).child(1).attrs.src).toBe(LEGACY_FIREFOX_DATA_URI);
    expect(doc.child(1).child(1).attrs.src.length).toBeGreaterThan(
      SURVEY_INLINE_IMAGE_MAX_BYTES
    );

    const serialized = DOMSerializer.fromSchema(schema).serializeFragment(
      doc.content
    );
    const container = document.createElement("div");
    container.appendChild(serialized);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      LEGACY_FIREFOX_DATA_URI
    );

    const roundtrip = Node.fromJSON(schema, doc.toJSON());
    expect(roundtrip.child(1).child(1).attrs.src).toBe(LEGACY_FIREFOX_DATA_URI);
    expect(roundtrip.eq(doc)).toBe(true);
  });

  it("parses Firefox-style HTML that stores the image as a data URI", () => {
    const schema = formElements.questions.schema;
    const wrap = document.createElement("div");
    wrap.innerHTML = `<h1 data-question="yes">Where do you fish?</h1><p>Reference the legend below.<img src="${LEGACY_FIREFOX_DATA_URI}" alt="legend"></p>`;
    const doc = DOMParser.fromSchema(schema).parse(wrap);
    const image = doc.child(1).child(1);
    expect(image.type.name).toBe("image");
    expect(image.attrs.src).toBe(LEGACY_FIREFOX_DATA_URI);
    expect(image.attrs.alt).toBe("legend");
  });

  it("does not rewrite a stored data URI when the document is edited", () => {
    const schema = formElements.questions.schema;
    const doc = Node.fromJSON(schema, legacyQuestionDocJSON());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, {
      state: EditorState.create({
        schema,
        doc,
        plugins: [surveyImageDropPlugin({ getMessages })],
      }),
    });
    view.dispatch(view.state.tr.insertText("!", 2));
    expect(view.state.doc.child(1).child(1).attrs.src).toBe(
      LEGACY_FIREFOX_DATA_URI
    );
    view.destroy();
    root.remove();
  });

  it("leaves in-editor image moves to ProseMirror even if the drag carries a file", () => {
    const schema = formElements.questions.schema;
    const doc = Node.fromJSON(schema, legacyQuestionDocJSON());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const plugin = surveyImageDropPlugin({ getMessages });
    const view = new EditorView(root, {
      state: EditorState.create({
        schema,
        doc,
        plugins: [plugin],
      }),
    });
    const file = makeFile("legend.png", "image/png", 64);
    const event = {
      dataTransfer: { files: [file] },
      preventDefault: jest.fn(),
      clientX: 0,
      clientY: 0,
    };
    view.dragging = {
      slice: new Slice(Fragment.from(doc.child(1).child(1)), 0, 0),
      move: true,
    };
    const handleDrop = plugin.props.handleDrop;
    expect(handleDrop).toBeDefined();
    const handled = handleDrop!.call(
      plugin,
      view,
      event as unknown as DragEvent,
      view.dragging.slice,
      true
    );
    expect(handled).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(view.state.doc.child(1).child(1).attrs.src).toBe(
      LEGACY_FIREFOX_DATA_URI
    );
    view.destroy();
    root.remove();
  });

  it("does not intercept paste of HTML that already contains a data URI image", () => {
    const schema = formElements.questions.schema;
    const doc = Node.fromJSON(schema, legacyQuestionDocJSON());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const plugin = surveyImageDropPlugin({ getMessages });
    const view = new EditorView(root, {
      state: EditorState.create({
        schema,
        doc,
        plugins: [plugin],
      }),
    });
    const event = {
      clipboardData: {
        types: ["text/html", "Files"],
        files: [makeFile("legend.png", "image/png", 64)],
        getData: () => `<img src="${LEGACY_FIREFOX_DATA_URI}" alt="legend">`,
      },
      preventDefault: jest.fn(),
    };
    const handlePaste = plugin.props.handlePaste;
    expect(handlePaste).toBeDefined();
    const handled = handlePaste!.call(
      plugin,
      view,
      event as unknown as ClipboardEvent,
      Slice.empty
    );
    expect(handled).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(view.state.doc.child(1).child(1).attrs.src).toBe(
      LEGACY_FIREFOX_DATA_URI
    );
    view.destroy();
    root.remove();
  });
});
