/* eslint-disable i18next/no-literal-string */
import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ReportCardActionMenu } from "./ReportCardActionMenu";
import { CardDependenciesContext } from "../context/CardDependenciesContext";
import { SpatialMetricState } from "../../generated/graphql";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock("framer-motion", () => {
  const makeMotion =
    (Tag: any) =>
    ({ children, animate, initial, transition, ...rest }: any) =>
      (
        <Tag data-animate-opacity={animate?.opacity} {...rest}>
          {children}
        </Tag>
      );
  return {
    motion: new Proxy(
      {},
      {
        get: (_target, prop) => makeMotion(prop),
      }
    ),
  };
});

describe("ReportCardActionMenu", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const baseContextValue = {
    metrics: [] as any[],
    sources: [] as any[],
    geographies: [] as any[],
    loading: false,
    errors: {},
    sketchClass: undefined,
    sketch: undefined,
  };

  test("renders nothing when hasMenuItems is false and not loading", () => {
    const { container } = render(
      <CardDependenciesContext.Provider value={baseContextValue}>
        <ReportCardActionMenu loading={false} hasMenuItems={false}>
          {null}
        </ReportCardActionMenu>
      </CardDependenciesContext.Provider>
    );

    expect(container.firstChild).toBeNull();
  });

  test("renders a visible indeterminate loading indicator without a dropdown button when hasMenuItems is false and loading", () => {
    render(
      <CardDependenciesContext.Provider
        value={{ ...baseContextValue, loading: true }}
      >
        <ReportCardActionMenu loading={true} hasMenuItems={false}>
          {null}
        </ReportCardActionMenu>
      </CardDependenciesContext.Provider>
    );

    act(() => {
      jest.advanceTimersByTime(250);
    });

    expect(screen.queryByRole("button")).toBeNull();
    const progress = screen.getByRole("progressbar");
    expect(progress).toBeInTheDocument();
    expect(progress).toHaveAttribute("data-animate-opacity", "1");
    expect(progress).not.toHaveAttribute("aria-valuenow");
  });

  test("keeps loading indicator visible and indeterminate when context is loading even if all hydrated metrics are complete", () => {
    render(
      <CardDependenciesContext.Provider
        value={{
          ...baseContextValue,
          loading: true,
          metrics: [
            {
              id: 1,
              state: SpatialMetricState.Complete,
              progress: 100,
              eta: null,
            },
          ],
        }}
      >
        <ReportCardActionMenu loading={true} hasMenuItems={true}>
          <ReportCardActionMenu.Item>
            Calculation details
          </ReportCardActionMenu.Item>
        </ReportCardActionMenu>
      </CardDependenciesContext.Provider>
    );

    act(() => {
      jest.advanceTimersByTime(250);
    });

    expect(screen.getByRole("button")).toBeInTheDocument();
    const progress = screen.getByRole("progressbar");
    expect(progress).toBeInTheDocument();
    expect(progress).toHaveAttribute("data-animate-opacity", "1");
    expect(progress).not.toHaveAttribute("aria-valuenow");
  });
});
