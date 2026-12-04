/* eslint-disable i18next/no-literal-string */
import { MockedProvider } from "@apollo/client/testing";
import * as Tooltip from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DialogProvider } from "../../../components/useDialog";
import i18n from "../../../i18n";
import DataTableReplacementVersionMenu from "./DataTableReplacementVersionMenu";

jest.mock("../../../useCurrentProjectMetadata", () => ({
  __esModule: true,
  default: () => ({
    loading: false,
    data: { project: { mapAccessToken: "token" } },
  }),
}));

beforeAll(async () => {
  if (typeof global.ResizeObserver === "undefined") {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!i18n.isInitialized) {
    await new Promise((resolve) => {
      i18n.on("initialized", resolve);
    });
  }
  await i18n.loadNamespaces(["admin:data", "common"]);
});

const parquetUrl =
  "https://uploads.seasketch.org/projects/demo/public/11111111-1111-1111-1111-111111111111/dataTables/upload/data.parquet";

function renderMenu() {
  const clicks: string[] = [];
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click() {
    clicks.push(this.href);
  };
  const view = render(
    <MemoryRouter initialEntries={["/demo/admin"]}>
      <MockedProvider>
        <DialogProvider>
          <Tooltip.Provider>
            <DataTableReplacementVersionMenu
              versionLabel="v1 → v2"
              fromVersion={1}
              tableName="Bird counts"
              downloadUrl={parquetUrl}
              sourceFilename="Bird counts.csv"
              canRollback={false}
              rollbackLoading={false}
              onRollback={() => undefined}
            />
          </Tooltip.Provider>
        </DialogProvider>
      </MockedProvider>
    </MemoryRouter>
  );
  return {
    ...view,
    clicks,
    restore() {
      HTMLAnchorElement.prototype.click = originalClick;
    },
  };
}

async function openMenu() {
  fireEvent.focus(screen.getByRole("button", { name: "v1 → v2" }));
  fireEvent.pointerMove(screen.getByRole("button", { name: "v1 → v2" }));
  return screen.findByRole("button", { name: "Download CSV" });
}

describe("DataTableReplacementVersionMenu", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("downloads the stored original csv when the file is present", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
    }) as unknown as typeof fetch;
    const view = renderMenu();
    try {
      const csv = await openMenu();
      const parquet = screen.getByRole("button", { name: "Download parquet" });
      await waitFor(() => {
        fireEvent.click(csv);
        expect(
          view.clicks.some((href) => href.includes("Bird%20counts.csv?download="))
        ).toBe(true);
      });
      fireEvent.click(parquet);
      expect(
        view.clicks.some((href) => href.includes("data.parquet?download="))
      ).toBe(true);
      expect(view.clicks.some((href) => href.includes("Bird"))).toBe(true);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining("Bird%20counts.csv"),
        expect.objectContaining({ method: "HEAD" })
      );
    } finally {
      view.restore();
    }
  });

  it("explains why the original csv cannot be downloaded when it was never stored", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
    }) as unknown as typeof fetch;
    const view = renderMenu();
    try {
      await openMenu();
      await waitFor(() => {
        fireEvent.click(
          screen.getByRole("button", { name: "Download CSV", hidden: true })
        );
        expect(screen.getByRole("dialog")).toHaveTextContent(
          "Original CSV is not available"
        );
      });
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "uploaded before SeaSketch started keeping"
      );
      expect(view.clicks).toEqual([]);
    } finally {
      view.restore();
    }
  });

  it("does not treat a failed check as a missing original file", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
    }) as unknown as typeof fetch;
    const view = renderMenu();
    try {
      await openMenu();
      await waitFor(() => {
        fireEvent.click(
          screen.getByRole("button", { name: "Download CSV", hidden: true })
        );
        expect(screen.getByRole("dialog")).toHaveTextContent(
          "Original CSV could not be checked"
        );
      });
      expect(screen.getByRole("dialog")).toHaveTextContent("Try again");
      expect(view.clicks).toEqual([]);
    } finally {
      view.restore();
    }
  });
});
