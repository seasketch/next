import { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LayerLinkModal from "./LayerLinkModal";
import MapBookmarkDetailsOverlay from "../components/MapBookmarkDetailsOverlay";
import {
  MapManagerContext,
  MapOverlayContext,
} from "./MapContextManager";
import { MapBookmarkKind, WorkerJobStatus } from "../generated/graphql";

const mockLoginWithRedirect = jest.fn();

jest.mock("@auth0/auth0-react", () => ({
  useAuth0: () => ({
    loginWithRedirect: mockLoginWithRedirect,
    user: { email: "visitor@example.org" },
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
      return { ...node, props: { ...node.props, children: flatten(node.props.children) } };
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
  layerLinkAccess: string | null;
  signedIn: boolean;
  supportEmail: string | null;
  tocItems: any[];
  missingLayers: string[];
} = {
  bookmark: null,
  layerLinkAccess: "ok",
  signedIn: false,
  supportEmail: "data@mpanetwork.ca",
  tocItems: [],
  missingLayers: [],
};

const mockEnsureLayerLink = jest.fn();
const mockSharingQuery = jest.fn();

jest.mock("../generated/graphql", () => {
  const actual = jest.requireActual("../generated/graphql");
  return {
    ...actual,
    useGetBookmarkQuery: () => ({
      data: mockState.bookmark ? { bookmarkById: mockState.bookmark } : { bookmarkById: null },
      loading: false,
    }),
    useLayerLinkAccessQuery: () => ({
      data: { layerLinkAccess: mockState.layerLinkAccess },
      loading: false,
    }),
    useMapBookmarkSubscription: () => ({}),
    useEnsureLayerLinkMutation: () => [mockEnsureLayerLink],
    useLayerLinkSharingQuery: (opts: any) => {
      mockSharingQuery(opts);
      return { data: null, loading: false };
    },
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
        me: mockState.signedIn ? { id: 42 } : null,
        project: {
          id: 1,
          name: "MPA Network",
          supportEmail: mockState.supportEmail,
          sessionIsAdmin: false,
        },
        projectPublicDetails: {
          id: 1,
          name: "MPA Network",
          supportEmail: mockState.supportEmail,
        },
      },
      loading: false,
    }),
    useGetMetadataQuery: () => ({ data: null, loading: false }),
  };
});

function withProviders(ui: ReactNode) {
  const fakeManager: any = {
    overlayCatalogSize: () => 5,
    getErrorsForBookmark: () => ({
      missingLayers: mockState.missingLayers,
      missingBasemap: false,
      missingSketches: [],
    }),
    getLayerLinkBookmarkData: jest.fn(async (stableId: string) => ({
      style: { version: 8, sources: {}, layers: [] },
      selectedBasemap: 1,
      basemapOptionalLayerStates: {},
      cameraOptions: { center: [-128, 52], zoom: 6, bearing: 0, pitch: 0 },
      mapDimensions: [1200, 800],
      basemapName: "Ocean",
      layerNames: { [stableId]: "Protected Sponge Reefs" },
      boundsAvailable: true,
    })),
    showMapBookmark: jest.fn(),
  };
  return (
    <MemoryRouter>
      <MapOverlayContext.Provider value={{ tableOfContentsItems: mockState.tocItems } as any}>
        <MapManagerContext.Provider value={{ manager: fakeManager, ready: true } as any}>
          {ui}
        </MapManagerContext.Provider>
      </MapOverlayContext.Provider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  mockLoginWithRedirect.mockReset();
  mockState.bookmark = null;
  mockState.layerLinkAccess = "ok";
  mockState.signedIn = false;
  mockState.supportEmail = "data@mpanetwork.ca";
  mockState.tocItems = [];
  mockState.missingLayers = [];
});

test("restricted published layer link (signed out) shows locked card with layer name, sign in, and contact email, without image or metadata", () => {
  mockState.layerLinkAccess = "restricted";
  mockState.signedIn = false;
  mockState.bookmark = {
    id: "11111111-1111-4111-8111-111111111111",
    kind: MapBookmarkKind.LayerLink,
    subjectStableId: "reef_1",
    subjectIsDraft: false,
    visibleDataLayers: ["reef_1"],
    layerNames: { reef_1: "Protected Sponge Reefs" },
    restrictedLayerIds: ["reef_1"],
    imageRestricted: true,
    imageId: null,
    screenshotJobStatus: WorkerJobStatus.Finished,
    createdAt: "2026-11-30T12:00:00.000Z",
  };

  render(
    withProviders(
      <LayerLinkModal
        mode="view"
        bookmarkId={mockState.bookmark.id}
        onClose={() => undefined}
      />
    )
  );

  expect(screen.getByText("Restricted layer")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Protected Sponge Reefs" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Contact data@mpanetwork\.ca/i })).toHaveAttribute(
    "href",
    expect.stringContaining("mailto:data@mpanetwork.ca")
  );
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.queryByText("Metadata")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Display on the map/i })).not.toBeInTheDocument();
  expect(screen.queryByText("Rendering map image…")).not.toBeInTheDocument();
});

test("restricted published layer link (signed in without access) shows locked card with contact button and no sign in button", () => {
  mockState.layerLinkAccess = "restricted";
  mockState.signedIn = true;
  mockState.bookmark = {
    id: "11111111-1111-4111-8111-111111111112",
    kind: MapBookmarkKind.LayerLink,
    subjectStableId: "reef_1",
    subjectIsDraft: false,
    visibleDataLayers: ["reef_1"],
    layerNames: { reef_1: "Protected Sponge Reefs" },
    restrictedLayerIds: ["reef_1"],
    imageRestricted: true,
    imageId: null,
    screenshotJobStatus: WorkerJobStatus.Finished,
    createdAt: "2026-11-30T12:00:00.000Z",
  };

  render(
    withProviders(
      <LayerLinkModal
        mode="view"
        bookmarkId={mockState.bookmark.id}
        onClose={() => undefined}
      />
    )
  );

  expect(screen.getByText("Restricted layer")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Protected Sponge Reefs" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Contact data@mpanetwork\.ca/i })).toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Display on the map/i })).not.toBeInTheDocument();
});

test("draft admin-only layer link shows locked Admins only card without spinning loader", () => {
  mockState.layerLinkAccess = "admins_only";
  mockState.signedIn = false;
  mockState.bookmark = null;

  render(
    withProviders(
      <LayerLinkModal
        mode="view"
        bookmarkId="11111111-1111-4111-8111-111111111113"
        onClose={() => undefined}
      />
    )
  );

  expect(screen.getByText("Admins only")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Contact data@mpanetwork\.ca/i })).toBeInTheDocument();
  expect(screen.queryByText("Rendering map image…")).not.toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

test("map_view bookmark with a small subset of restricted layers hides preview image, shows per-layer warning, and keeps Display on the map", () => {
  mockState.signedIn = false;
  mockState.missingLayers = ["sec_1"];
  mockState.bookmark = {
    id: "22222222-2222-4222-8222-222222222221",
    kind: MapBookmarkKind.MapView,
    visibleDataLayers: ["pub_1", "pub_2", "pub_3", "sec_1"],
    layerNames: {
      pub_1: "Bathymetry",
      pub_2: "Coastline",
      pub_3: "Marine Parks",
      sec_1: "Protected Sponge Reefs",
    },
    restrictedLayerIds: ["sec_1"],
    imageRestricted: true,
    imageId: null,
    clientGeneratedThumbnail: null,
    screenshotJobStatus: WorkerJobStatus.Finished,
    createdAt: "2026-11-30T12:00:00.000Z",
    basemapName: "Ocean",
    cameraOptions: { center: [-128, 52], zoom: 6, bearing: 0, pitch: 0 },
    mapDimensions: [1200, 800],
    creator: { fullname: "Stephen Finnis", nickname: null, picture: null },
  };

  render(
    withProviders(
      <MapBookmarkDetailsOverlay
        bookmarkId={mockState.bookmark.id}
        onRequestClose={() => undefined}
      />
    )
  );

  expect(screen.getByText("Preview image hidden")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Display on the map/i })).toBeInTheDocument();
  expect(screen.getByText("Protected Sponge Reefs")).toBeInTheDocument();
  expect(screen.getByText("Restricted")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Contact data@mpanetwork\.ca/i })).toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

test("map_view bookmark with all layers restricted renders as a locked card without Display on the map", () => {
  mockState.signedIn = true;
  mockState.missingLayers = ["sec_1", "sec_2"];
  mockState.bookmark = {
    id: "22222222-2222-4222-8222-222222222222",
    kind: MapBookmarkKind.MapView,
    visibleDataLayers: ["sec_1", "sec_2"],
    layerNames: {
      sec_1: "Protected Sponge Reefs",
      sec_2: "Confidential Fishing Effort",
    },
    restrictedLayerIds: ["sec_1", "sec_2"],
    imageRestricted: true,
    imageId: null,
    clientGeneratedThumbnail: null,
    screenshotJobStatus: WorkerJobStatus.Finished,
    createdAt: "2026-11-30T12:00:00.000Z",
    basemapName: "Ocean",
    cameraOptions: { center: [-128, 52], zoom: 6, bearing: 0, pitch: 0 },
    mapDimensions: [1200, 800],
    creator: { fullname: "Stephen Finnis", nickname: null, picture: null },
  };

  render(
    withProviders(
      <MapBookmarkDetailsOverlay
        bookmarkId={mockState.bookmark.id}
        onRequestClose={() => undefined}
      />
    )
  );

  expect(screen.getByText("Restricted map bookmark")).toBeInTheDocument();
  expect(screen.getByText("Protected Sponge Reefs")).toBeInTheDocument();
  expect(screen.getByText("Confidential Fishing Effort")).toBeInTheDocument();
  expect(screen.getAllByText("Restricted")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Contact data@mpanetwork\.ca/i })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Display on the map/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

test("signed-in non-admin creating a published layer link skips admin sharing query and passes refresh: false", async () => {
  mockEnsureLayerLink.mockReset();
  mockSharingQuery.mockReset();
  mockState.signedIn = true;
  mockState.tocItems = [
    {
      id: 10,
      stableId: "pub_reef",
      title: "Protected Sponge Reefs",
      isFolder: false,
      parentStableId: null,
    },
  ];
  const createdId = "33333333-3333-4333-8333-333333333333";
  mockState.bookmark = {
    id: createdId,
    kind: MapBookmarkKind.LayerLink,
    subjectStableId: "pub_reef",
    subjectIsDraft: false,
    visibleDataLayers: ["pub_reef"],
    layerNames: { pub_reef: "Protected Sponge Reefs" },
    restrictedLayerIds: [],
    imageRestricted: false,
    imageId: "img_ok",
    screenshotJobStatus: WorkerJobStatus.Finished,
  };
  mockEnsureLayerLink.mockResolvedValue({
    data: {
      ensureLayerLink: {
        mapBookmark: mockState.bookmark,
      },
    },
  });

  render(
    withProviders(
      <LayerLinkModal
        mode="create"
        place="published"
        stableId="pub_reef"
        onClose={() => undefined}
      />
    )
  );

  await waitFor(() => {
    expect(mockEnsureLayerLink).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({
          slug: "mpatt",
          stableId: "pub_reef",
          draft: false,
          refresh: false,
        }),
      })
    );
  });

  // Admin-only sharing query must be skipped for non-admins.
  expect(mockSharingQuery).toHaveBeenCalled();
  for (const [opts] of mockSharingQuery.mock.calls) {
    expect(opts.skip).toBe(true);
  }

  expect(
    await screen.findByDisplayValue(new RegExp(`/mpatt/layers/${createdId}$`))
  ).toBeInTheDocument();
});
