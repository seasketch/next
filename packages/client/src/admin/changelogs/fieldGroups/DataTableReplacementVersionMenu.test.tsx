/* eslint-disable i18next/no-literal-string */
import { MockedProvider } from "@apollo/client/testing";
import * as Tooltip from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18n from "../../../i18n";
import DataTableReplacementVersionMenu from "./DataTableReplacementVersionMenu";

beforeAll(async () => {
  if (!i18n.isInitialized) {
    await new Promise((resolve) => {
      i18n.on("initialized", resolve);
    });
  }
  await i18n.loadNamespaces("admin:data");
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
        <Tooltip.Provider>
          <DataTableReplacementVersionMenu
            versionLabel="v1 → v2"
            fromVersion={1}
            tableName="Bird counts"
            downloadUrl={parquetUrl}
            canRollback={false}
            rollbackLoading={false}
            onRollback={() => undefined}
          />
        </Tooltip.Provider>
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

describe("DataTableReplacementVersionMenu", () => {
  it("offers the original csv and the parquet for a replaced version", async () => {
    const view = renderMenu();
    try {
      fireEvent.focus(screen.getByRole("button", { name: "v1 → v2" }));
      fireEvent.pointerMove(screen.getByRole("button", { name: "v1 → v2" }));
      const csv = await screen.findByRole("button", { name: "Download CSV" });
      const parquet = screen.getByRole("button", { name: "Download parquet" });
      fireEvent.click(csv);
      fireEvent.click(parquet);
      await waitFor(() => {
        expect(view.clicks.some((href) => href.includes("/csv?download="))).toBe(
          true
        );
      });
      expect(
        view.clicks.some((href) => href.includes("data.parquet?download="))
      ).toBe(true);
      expect(view.clicks.some((href) => href.includes("Bird"))).toBe(true);
    } finally {
      view.restore();
    }
  });
});
