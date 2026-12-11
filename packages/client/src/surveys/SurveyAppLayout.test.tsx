/* eslint-disable i18next/no-literal-string */
import React from "react";
import { render } from "@testing-library/react";
import SurveyAppLayout from "./SurveyAppLayout";
import {
  ComputedFormElementStyle,
  defaultStyle,
  SURVEY_SMALL_MEDIA_QUERY,
} from "./appearance";
import { FormElementLayout } from "../generated/graphql";

function makeStyle(
  overrides: Partial<ComputedFormElementStyle>
): ComputedFormElementStyle {
  return {
    ...defaultStyle,
    backgroundColor: "#143536",
    backgroundColor2: "#143536",
    textClass: "text-white",
    secondaryColor: "#2e73b6",
    secondaryColor2: "#2e73b6",
    secondaryTextClass: "text-white",
    isDark: true,
    isSmall: false,
    layout: FormElementLayout.MapSidebarLeft,
    ...overrides,
  };
}

describe("SurveyAppLayout responsive breakpoints", () => {
  test("small survey breakpoint covers portrait tablets up to 900px", () => {
    expect(SURVEY_SMALL_MEDIA_QUERY).toBe("(max-width: 900px)");
  });

  test("MapSidebarLeft uses 350px minimum sidebar width and compact intermediate padding", () => {
    const { baseElement } = render(
      <SurveyAppLayout
        progress={0.5}
        style={makeStyle({
          isSmall: false,
          layout: FormElementLayout.MapSidebarLeft,
        })}
        practice={false}
      >
        <div>Form content</div>
      </SurveyAppLayout>
    );

    const gridEl = baseElement.querySelector(".grid") as HTMLElement;
    expect(gridEl).not.toBeNull();
    expect(gridEl.getAttribute("style")).toContain("minmax(350px, 1fr) 2fr");

    const contentEl = Array.from(baseElement.querySelectorAll("div")).find(
      (el) => el.style.gridArea === "content"
    ) as HTMLElement;
    expect(contentEl).toBeDefined();
    expect(contentEl.className).toContain("lg:p-4");
    expect(contentEl.className).toContain("xl:p-5");
    expect(contentEl.className).toContain("1.5xl:p-10");
  });

  test("MapSidebarRight uses 350px minimum sidebar width", () => {
    const { baseElement } = render(
      <SurveyAppLayout
        progress={0.5}
        style={makeStyle({
          isSmall: false,
          layout: FormElementLayout.MapSidebarRight,
        })}
        practice={false}
      >
        <div>Form content</div>
      </SurveyAppLayout>
    );

    const gridEl = baseElement.querySelector(".grid") as HTMLElement;
    expect(gridEl.getAttribute("style")).toContain("2fr minmax(350px, 1fr)");
  });

  test("non-map Left layout keeps 480px minimum sidebar width", () => {
    const { baseElement } = render(
      <SurveyAppLayout
        progress={0.5}
        style={makeStyle({
          isSmall: false,
          layout: FormElementLayout.Left,
        })}
        practice={false}
      >
        <div>Form content</div>
      </SurveyAppLayout>
    );

    const gridEl = baseElement.querySelector(".grid") as HTMLElement;
    expect(gridEl.getAttribute("style")).toContain("minmax(480px, 1fr)");
  });

  test("MapFullscreen hides content without md:flex override on 768px-900px tablets", () => {
    const { baseElement } = render(
      <SurveyAppLayout
        progress={0.5}
        style={makeStyle({
          isSmall: true,
          layout: FormElementLayout.MapFullscreen,
        })}
        practice={false}
      >
        <div>Hidden form content</div>
      </SurveyAppLayout>
    );

    const contentEl = Array.from(baseElement.querySelectorAll("div")).find(
      (el) => el.style.gridArea === "content"
    ) as HTMLElement;
    expect(contentEl).toBeDefined();
    expect(contentEl.className).toContain("hidden");
    expect(contentEl.className).not.toContain("md:flex");
  });
});
