import { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { TableOfContentsItemMenu } from "./TableOfContentsItemMenu";
import {
  LayerTreeContext,
  MapManagerContext,
} from "../../dataLayers/MapContextManager";
import { LayerLinkContext } from "../../dataLayers/LayerLinkProvider";
import { TableOfContentsMetadataModalContext } from "../../dataLayers/TableOfContentsMetadataModal";
import { DataDownloadModalContext } from "../../dataLayers/DataDownloadModal";

jest.mock("react-i18next", () => ({
  Trans: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("../../getSlug", () => () => "mpatt");

const mockMetadataState = {
  me: null as { id: number } | null,
  sessionIsAdmin: false,
};

jest.mock("../../generated/graphql", () => {
  const actual = jest.requireActual("../../generated/graphql");
  return {
    ...actual,
    useProjectMetadataQuery: () => ({
      data: {
        me: mockMetadataState.me,
        project: {
          id: 1,
          sessionIsAdmin: mockMetadataState.sessionIsAdmin,
        },
      },
      loading: false,
    }),
  };
});

const FakeMenu: any = {
  Content: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Item: ({
    children,
    onSelect,
  }: {
    children: ReactNode;
    onSelect?: () => void;
  }) => (
    <button type="button" role="menuitem" onClick={onSelect}>
      {children}
    </button>
  ),
  Label: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: () => <hr />,
};

function renderMenu(itemOverrides: Record<string, unknown> = {}) {
  const openCreator = jest.fn();
  const openMetadata = jest.fn();
  const item: any = {
    id: 10,
    stableId: "reef_1",
    title: "Reef Habitat",
    isFolder: false,
    enableDownload: false,
    primaryDownloadUrl: null,
    hideChildren: false,
    ...itemOverrides,
  };
  render(
    <LayerLinkContext.Provider value={{ enabled: true, openCreator }}>
      <TableOfContentsMetadataModalContext.Provider
        value={{ open: openMetadata, close: jest.fn() } as any}
      >
        <DataDownloadModalContext.Provider
          value={{
            dataDownloadModal: null,
            setDataDownloadModal: jest.fn(),
          }}
        >
          <MapManagerContext.Provider
            value={{
              manager: {
                zoomToTocItem: jest.fn(),
                moveLayerToTop: jest.fn(),
                moveLayerToBottom: jest.fn(),
              } as any,
              ready: true,
            }}
          >
            <LayerTreeContext.Provider
              value={{ layerStatesByTocStaticId: {} } as any}
            >
              <TableOfContentsItemMenu type={FakeMenu} items={[item]} />
            </LayerTreeContext.Provider>
          </MapManagerContext.Provider>
        </DataDownloadModalContext.Provider>
      </TableOfContentsMetadataModalContext.Provider>
    </LayerLinkContext.Provider>
  );
  return { openCreator, openMetadata };
}

test("hides Link to layer for signed-out visitors", () => {
  mockMetadataState.me = null;
  mockMetadataState.sessionIsAdmin = false;
  renderMenu();
  expect(
    screen.queryByRole("menuitem", { name: "Link to layer" })
  ).not.toBeInTheDocument();
});

test("shows Link to layer for signed-in non-admins and opens the creator", () => {
  mockMetadataState.me = { id: 42 };
  mockMetadataState.sessionIsAdmin = false;
  const { openCreator } = renderMenu();
  const menuItem = screen.getByRole("menuitem", { name: "Link to layer" });
  expect(menuItem).toBeInTheDocument();
  menuItem.click();
  expect(openCreator).toHaveBeenCalledWith("reef_1");
});

test("shows View metadata for hide-children folders", () => {
  const { openMetadata } = renderMenu({
    isFolder: true,
    hideChildren: true,
    title: "Combined habitat",
  });
  expect(
    screen.queryByRole("menuitem", { name: "Zoom to bounds" })
  ).not.toBeInTheDocument();
  const menuItem = screen.getByRole("menuitem", { name: "View metadata" });
  expect(menuItem).toBeInTheDocument();
  menuItem.click();
  expect(openMetadata).toHaveBeenCalledWith(10, "Combined habitat");
});

test("hides View metadata for regular folders", () => {
  renderMenu({
    isFolder: true,
    hideChildren: false,
    title: "Habitats",
  });
  expect(
    screen.queryByRole("menuitem", { name: "View metadata" })
  ).not.toBeInTheDocument();
});
