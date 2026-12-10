/* eslint-disable i18next/no-literal-string */
import React, { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import useDialog, { DialogProvider } from "./useDialog";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

/**
 * Mirrors AdminApp: an effect depends on `alert` and opens the join dialog.
 * `alert` used to be a new function every time the dialog state changed, so
 * this effect called itself until React aborted with maximum update depth.
 */
function AlertFromEffect({ runs }: { runs: { current: number } }) {
  const { alert } = useDialog();
  useEffect(() => {
    runs.current += 1;
    // Stop a regression from pegging the test runner. The old dialog API
    // rebuilt `alert` when it opened, so this effect never settled.
    if (runs.current > 2) {
      throw new Error("alert effect looped");
    }
    void alert("The admin dashboard is limited to project participants", {
      description:
        "You must join the project and share a profile to enable admin privileges.",
    });
  }, [alert, runs]);
  return null;
}

describe("useDialog", () => {
  test("opening an alert from an effect does not retrigger that effect", async () => {
    const runs = { current: 0 };
    render(
      <DialogProvider>
        <AlertFromEffect runs={runs} />
      </DialogProvider>
    );

    expect(
      screen.getByRole("dialog", {
        name: "The admin dashboard is limited to project participants",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "You must join the project and share a profile to enable admin privileges."
      )
    ).toBeInTheDocument();
    expect(runs.current).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(
      screen.queryByRole("dialog", {
        name: "The admin dashboard is limited to project participants",
      })
    ).not.toBeInTheDocument();
    expect(runs.current).toBe(1);
  });
});
