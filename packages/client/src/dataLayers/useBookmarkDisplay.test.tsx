import { ReactElement, ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LayerLinkModal from "./LayerLinkModal";
import MapBookmarkDetailsOverlay from "../components/MapBookmarkDetailsOverlay";
import {
  MapManagerContext,
  MapOverlayContext,
  MapOverlayContextState,
} from "./MapContextManager";
import { MapBookmarkKind, WorkerJobStatus } from "../generated/graphql";

jest.mock("@auth0/auth0-react", () => ({
  useAuth0: () => ({
    loginWithRedirect: jest.fn(),
    user: null,
  }),
}));

jest.mock("@apollo/client", () => ({
  ...jest.requireActual("@apollo/client"),
  useApolloClient: () => ({}),
}));

jest.mock("react-i18next", () => {
  const flatten = (node: any): any => {
    if (node == null || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return node;
    if (Array.isArray(node)) return node.map(flatten);
    if (typeof node === "object" && !("$$typeof" in node)) {
      return Object.values(node).join(" ");
    }
    if (node.props && node.props.children) {
      return {
        ...node,
        props: { ...node.props, children: flatten(node.props.children) },
      };
    }
    return node;
  };
  return {
    useTranslation: () => ({
      t: (key: string, vars?: Record<string, unknown>) => {
        if (!vars) {
          return key;
        }
        return Object.keys(vars).reduce(
          (acc, name) => acc.replace(`{{${name}}}`, String(vars[name])),
          key
        );
      },
    }),
    Trans: ({ children }: { children: ReactNode }) => <>{flatten(children)}</>,
  };
});

jest.mock("../getSlug", () => () => "mpatt");

const mockState: {
  bookmark: any;
  tocItems: any[];
} = {
  bookmark: null,
  tocItems: [],
};

jest.mock("../generated/graphql", () => {
  const actual = jest.requireActual("../generated/graphql");
  return {
    ...actual,
    useGetBookmarkQuery: () => ({
      data: mockState.bookmark
        ? { bookmarkById: mockState.bookmark }
        : { bookmarkById: null },
      loading: false,
    }),
    useLayerLinkAccessQuery: () => ({
      data: { layerLinkAccess: "ok" },
      loading: false,
    }),
    useMapBookmarkSubscription: () => ({}),
    useEnsureLayerLinkMutation: () => [jest.fn()],
    useLayerLinkSharingQuery: () => ({ data: null, loading: false }),
    usePublishedTableOfContentsQuery: () => ({
      data: {
        projectBySlug: {
          id: 1,
          tableOfContentsItems: mockState.tocItems,
        },
      },
      loading: false,
    }),
    useProjectMetadataQuery: () => ({
      data: {
        me: null,
        project: {
          id: 1,
          name: "MPA Network",
          supportEmail: "data@mpanetwork.ca",
          sessionIsAdmin: false,
        },
        projectPublicDetails: {
          id: 1,
          name: "MPA Network",
          supportEmail: "data@mpanetwork.ca",
        },
      },
      loading: false,
    }),
    useGetMetadataQuery: () => ({ data: null, loading: false }),
  };
});

function createFakeManager(showImpl?: () => Promise<void>) {
  return {
    overlayCatalogSize: () => 5,
    getErrorsForBookmark: () => ({
      missingLayers: [],
      missingBasemap: false,
      missingSketches: [],
    }),
    showMapBookmark: jest.fn(showImpl || (() => Promise.resolve())),
  } as any;
}

function renderWithProviders(
  ui: ReactNode,
  opts: {
    manager: any;
    ready?: boolean;
    overlay?: Partial<MapOverlayContextState>;
  }
) {
  const overlayValue: MapOverlayContextState = {
    layerStatesByTocStaticId: {},
    styleHash: "",
    tableOfContentsItems: mockState.tocItems,
    ...opts.overlay,
  };
  return render(
    <MemoryRouter>
      <MapOverlayContext.Provider value={overlayValue}>
        <MapManagerContext.Provider
          value={{
            manager: opts.manager,
            ready: opts.ready ?? true,
            containerPortal: null,
          }}
        >
          {ui}
        </MapManagerContext.Provider>
      </MapOverlayContext.Provider>
    </MemoryRouter>
  );
}

function rerenderWithProviders(
  rerender: (ui: ReactElement) => void,
  ui: ReactNode,
  opts: {
    manager: any;
    ready?: boolean;
    overlay?: Partial<MapOverlayContextState>;
  }
) {
  const overlayValue: MapOverlayContextState = {
    layerStatesByTocStaticId: {},
    styleHash: "",
    tableOfContentsItems: mockState.tocItems,
    ...opts.overlay,
  };
  rerender(
    <MemoryRouter>
      <MapOverlayContext.Provider value={overlayValue}>
        <MapManagerContext.Provider
          value={{
            manager: opts.manager,
            ready: opts.ready ?? true,
            containerPortal: null,
          }}
        >
          {ui}
        </MapManagerContext.Provider>
      </MapOverlayContext.Provider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  mockState.tocItems = [
    {
      id: 101,
      stableId: "reef_1",
      title: "Protected Sponge Reefs",
      isFolder: false,
      dataLayerId: 201,
      hasMetadata: false,
    },
  ];
  mockState.bookmark = {
    id: "11111111-1111-4111-8111-111111111111",
    kind: MapBookmarkKind.LayerLink,
    subjectStableId: "reef_1",
    subjectIsDraft: false,
    visibleDataLayers: ["reef_1"],
    layerNames: { reef_1: "Protected Sponge Reefs" },
    restrictedLayerIds: [],
    imageRestricted: false,
    imageId: "img-1",
    screenshotJobStatus: WorkerJobStatus.Finished,
  };
});

test("LayerLinkModal: clicking Display while layersAndSources is still loading disables button with spinner, prevents closing, and shows map + closes once loaded", async () => {
  const manager = createFakeManager();
  const onClose = jest.fn();
  const modal = (
    <LayerLinkModal
      mode="view"
      bookmarkId={mockState.bookmark.id}
      onClose={onClose}
    />
  );

  const { rerender } = renderWithProviders(modal, {
    manager,
    ready: true,
    overlay: { layersAndSourcesLoaded: false },
  });

  const displayBtn = screen.getByRole("button", { name: /Display on the map/i });
  const closeBtn = screen.getByRole("button", { name: "Close" });
  expect(displayBtn).not.toBeDisabled();
  expect(closeBtn).not.toBeDisabled();

  fireEvent.click(displayBtn);

  // Immediately enters disabled + spinner + locked modal state
  expect(displayBtn).toBeDisabled();
  expect(displayBtn).toHaveAttribute("aria-busy", "true");
  expect(displayBtn.querySelector('[role="progressbar"]')).toBeInTheDocument();
  expect(closeBtn).toBeDisabled();
  expect(manager.showMapBookmark).not.toHaveBeenCalled();

  // Attempt all close actions while waiting: Close button, Escape key, backdrop click
  fireEvent.click(closeBtn);
  fireEvent.keyDown(document, { key: "Escape" });
  const dialog = screen.getByRole("dialog");
  if (dialog.parentElement) {
    fireEvent.mouseDown(dialog.parentElement);
  }
  expect(onClose).not.toHaveBeenCalled();

  // Now layersAndSources finishes loading and syncs into the manager
  rerenderWithProviders(rerender, modal, {
    manager,
    ready: true,
    overlay: { layersAndSourcesLoaded: true },
  });

  await waitFor(() => {
    expect(manager.showMapBookmark).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

test("LayerLinkModal: if layersAndSources fails while waiting, unlocks modal and shows error feedback with retry", async () => {
  const manager = createFakeManager();
  const onClose = jest.fn();
  const retryLayersAndSources = jest.fn(() => Promise.resolve());
  const modal = (
    <LayerLinkModal
      mode="view"
      bookmarkId={mockState.bookmark.id}
      onClose={onClose}
    />
  );

  const { rerender } = renderWithProviders(modal, {
    manager,
    ready: true,
    overlay: { layersAndSourcesLoaded: false, retryLayersAndSources },
  });

  fireEvent.click(screen.getByRole("button", { name: /Display on the map/i }));
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();

  // Query fails
  rerenderWithProviders(rerender, modal, {
    manager,
    ready: true,
    overlay: {
      layersAndSourcesLoaded: false,
      layersAndSourcesError: new Error("Network failure"),
      retryLayersAndSources,
    },
  });

  await waitFor(() => {
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Could not load map layer data/i
    );
  });
  expect(manager.showMapBookmark).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  // Close is now re-enabled
  const closeBtn = screen.getByRole("button", { name: "Close" });
  expect(closeBtn).not.toBeDisabled();

  // Clicking Try again retries the query and re-locks until ready
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retryLayersAndSources).toHaveBeenCalledTimes(1);

  rerenderWithProviders(rerender, modal, {
    manager,
    ready: true,
    overlay: {
      layersAndSourcesLoaded: true,
      layersAndSourcesError: undefined,
      retryLayersAndSources,
    },
  });

  await waitFor(() => {
    expect(manager.showMapBookmark).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

test("MapBookmarkDetailsOverlay: waits for layersAndSources, blocks Escape/Close, and shows error if showMapBookmark throws", async () => {
  mockState.bookmark = {
    id: "22222222-2222-4222-8222-222222222222",
    kind: MapBookmarkKind.MapView,
    visibleDataLayers: ["reef_1"],
    layerNames: { reef_1: "Protected Sponge Reefs" },
    restrictedLayerIds: [],
    imageRestricted: false,
    imageId: "img-2",
    screenshotJobStatus: WorkerJobStatus.Finished,
    creator: { fullname: "Ada Lovelace" },
    createdAt: "2026-01-01T00:00:00Z",
    basemapName: "Ocean",
  };
  const manager = createFakeManager(() =>
    Promise.reject(new Error("Style failed"))
  );
  const onRequestClose = jest.fn();
  const modal = (
    <MapBookmarkDetailsOverlay
      bookmarkId={mockState.bookmark.id}
      onRequestClose={onRequestClose}
    />
  );

  const { rerender } = renderWithProviders(modal, {
    manager,
    ready: true,
    overlay: { layersAndSourcesLoaded: false },
  });

  const displayBtn = screen.getByRole("button", { name: /Display on the map/i });
  fireEvent.click(displayBtn);

  expect(displayBtn).toBeDisabled();
  expect(displayBtn.querySelector('[role="progressbar"]')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onRequestClose).not.toHaveBeenCalled();

  rerenderWithProviders(rerender, modal, {
    manager,
    ready: true,
    overlay: { layersAndSourcesLoaded: true },
  });

  await waitFor(() => {
    expect(manager.showMapBookmark).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Could not display this view on the map/i
    );
  });
  expect(onRequestClose).not.toHaveBeenCalled();

  // Modal can be closed after failure
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onRequestClose).toHaveBeenCalledTimes(1);
});

test("MapBookmarkDetailsOverlay: copies the bookmark link from the card footer", async () => {
  mockState.bookmark = {
    id: "33333333-3333-4333-8333-333333333333",
    kind: MapBookmarkKind.Forum,
    visibleDataLayers: ["reef_1"],
    layerNames: { reef_1: "Protected Sponge Reefs" },
    restrictedLayerIds: [],
    imageRestricted: false,
    imageId: "img-3",
    screenshotJobStatus: WorkerJobStatus.Finished,
    creator: { fullname: "Ada Lovelace" },
    createdAt: "2026-01-01T00:00:00Z",
    basemapName: "Ocean",
  };
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });

  renderWithProviders(
    <MapBookmarkDetailsOverlay
      bookmarkId={mockState.bookmark.id}
      onRequestClose={() => undefined}
    />,
    {
      manager: createFakeManager(),
      ready: true,
      overlay: { layersAndSourcesLoaded: true },
    }
  );

  // eslint-disable-next-line i18next/no-literal-string
  const expectedUrl = `${window.location.origin}/mpatt/bookmarks/${mockState.bookmark.id}`;
  expect(
    // eslint-disable-next-line i18next/no-literal-string
    screen.getByText("Anyone with this link can open this map view.")
  ).toBeInTheDocument();
  const link = screen.getByRole("textbox", { name: "Link" });
  expect(link).toHaveValue(expectedUrl);

  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledWith(expectedUrl);
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
  });
});
