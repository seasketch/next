/* eslint-disable i18next/no-literal-string */
import sketchPopupContent, {
  SketchPopupContentOptions,
} from "./sketchPopupContent";

function options(
  overrides?: Partial<SketchPopupContentOptions>
): SketchPopupContentOptions {
  return {
    name: "Aleipata reserve",
    byline: "You created this sketch on 12/29/2026",
    viewReports: { label: "View Reports", onClick: jest.fn() },
    edit: { label: "Edit", onClick: jest.fn() },
    hide: { label: "hide", onClick: jest.fn() },
    ...overrides,
  };
}

function labels(el: HTMLElement) {
  return Array.from(el.querySelectorAll("button")).map((b) => b.textContent);
}

describe("sketchPopupContent", () => {
  test("each button runs its own action", () => {
    const opts = options();
    const el = sketchPopupContent(opts);
    expect(labels(el)).toEqual(["View Reports", "Edit", "hide"]);
    const [viewReports, edit, hide] = Array.from(el.querySelectorAll("button"));
    viewReports.click();
    expect(opts.viewReports.onClick).toHaveBeenCalledTimes(1);
    expect(opts.edit!.onClick).not.toHaveBeenCalled();
    edit.click();
    expect(opts.edit!.onClick).toHaveBeenCalledTimes(1);
    hide.click();
    expect(opts.hide.onClick).toHaveBeenCalledTimes(1);
  });

  test("shared sketches link to their topic and have no edit button", () => {
    const onClick = jest.fn();
    const el = sketchPopupContent(
      options({
        edit: undefined,
        topic: { prefix: "in", title: "Reserve options", onClick },
      })
    );
    expect(labels(el)).toEqual(["Reserve options", "View Reports", "hide"]);
    el.querySelector("button")!.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("markup in names and titles is shown as text", () => {
    const markup = `<img src=x onerror="alert(1)"><b>draft</b>`;
    const el = sketchPopupContent(
      options({
        name: markup,
        byline: markup,
        topic: { prefix: "in", title: markup, onClick: jest.fn() },
      })
    );
    expect(el.querySelector("img, b")).toBeNull();
    expect(el.querySelector("h2")!.textContent).toBe(markup);
  });
});
