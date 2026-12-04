/* eslint-disable i18next/no-literal-string */
import { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route } from "react-router-dom";
import Settings from "./Settings";
import { AdminMobileHeaderContext } from "./AdminMobileHeaderContext";

jest.mock("@auth0/auth0-react", () => ({
  useAuth0: () => ({
    user: { email: "admin@example.org" },
    getAccessTokenSilently: jest.fn(),
  }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
  Trans: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("../getSlug", () => () => "mpatt");

let mockIsSuperuser = false;
jest.mock("../useIsSuperuser", () => () => mockIsSuperuser);

jest.mock("../useCurrentProjectMetadata", () => () => ({
  data: {
    project: {
      id: 7,
      name: "MPATT",
      slug: "mpatt",
      url: "https://seasketch.org/mpatt/app",
      supportEmail: "data@mpanetwork.ca",
      showScalebarByDefault: true,
      showLegendByDefault: false,
      hideForums: false,
      hideSketches: false,
      hideOverlays: false,
    },
  },
}));

jest.mock("../components/GlobalErrorHandler", () => ({
  useGlobalErrorHandler: () => jest.fn(),
}));

jest.mock("../components/useDialog", () => () => ({
  prompt: jest.fn(),
  confirm: jest.fn(),
  alert: jest.fn(),
}));

jest.mock("./ProjectAPIKeys", () => ({
  __esModule: true,
  default: ({ projectId }: { projectId: number }) => (
    <div data-testid="project-api-keys">API Keys for {projectId}</div>
  ),
}));

jest.mock("./AboutPageSettings", () => ({
  __esModule: true,
  default: () => <div data-testid="about-settings" />,
}));

jest.mock("./SupportedLanguagesSettings", () => ({
  __esModule: true,
  default: () => <div data-testid="languages-settings" />,
}));

jest.mock("./ProjectAutosaveInput", () => ({
  __esModule: true,
  default: () => <div />,
}));

jest.mock("../components/TranslatedPropControl", () => ({
  __esModule: true,
  default: () => <div />,
}));

jest.mock("mapbox-gl", () => ({
  Map: jest.fn(() => ({
    on: jest.fn(),
    remove: jest.fn(),
    addControl: jest.fn(),
    resize: jest.fn(),
  })),
  accessToken: "",
}));

jest.mock("@mapbox/mapbox-gl-draw", () => jest.fn(() => ({})));
jest.mock("mapbox-gl-draw-rectangle-mode", () => ({}));
jest.mock("@mapbox/mapbox-gl-draw-static-mode", () => ({}));

jest.mock("../generated/graphql", () => {
  const actual = jest.requireActual("../generated/graphql");
  return {
    ...actual,
    useUpdateProjectSettingsMutation: () => [jest.fn(), {}],
    useProjectAccessControlSettingsQuery: () => ({ data: null, loading: false }),
    useUpdateProjectAccessControlSettingsMutation: () => [jest.fn(), {}],
    useProjectRegionQuery: () => ({ data: null, loading: false }),
    useUpdateProjectRegionMutation: () => [jest.fn(), {}],
    useMapboxApiKeysQuery: () => ({ data: null, loading: false }),
    useUpdateOfflineEnabledMutation: () => [jest.fn(), {}],
    useProjectHostingQuotaQuery: () => ({ data: null, loading: false }),
    useUpdateDataHostingQuotaMutation: () => [jest.fn(), {}],
    useUpdateHideSketchesMutation: () => [jest.fn(), {}],
    useUpdateHideForumsMutation: () => [jest.fn(), {}],
    useUpdateHideOverlaysMutation: () => [jest.fn(), {}],
    useUpdateShowScalebarByDefaultMutation: () => [jest.fn(), {}],
    useUpdateShowLegendByDefaultMutation: () => [jest.fn(), {}],
    useUpdateFeatureFlagsMutation: () => [jest.fn(), {}],
    useReprocessAllLegacyDataSourcesMutation: () => [jest.fn(), {}],
  };
});

function renderSettings(initialEntry = "/mpatt/admin") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AdminMobileHeaderContext.Provider
        value={{ state: {}, setState: jest.fn() } as any}
      >
        <Route path="/:slug/admin">
          <Settings />
        </Route>
      </AdminMobileHeaderContext.Provider>
    </MemoryRouter>
  );
}

test("shows ProjectAPIKeys with #api-keys anchor for non-superuser project admins", () => {
  mockIsSuperuser = false;
  renderSettings("/mpatt/admin");

  const card = screen.getByTestId("project-api-keys");
  expect(card).toHaveTextContent("API Keys for 7");
  expect(card.closest("#api-keys")).toBeInTheDocument();
  expect(screen.queryByText("Superuser Settings")).not.toBeInTheDocument();
});

test("scrolls directly to #api-keys when navigated with the #api-keys hash", async () => {
  mockIsSuperuser = false;
  const scrollIntoView = jest.fn();
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollIntoView;
  try {
    renderSettings("/mpatt/admin#api-keys");
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "start",
      });
    });
  } finally {
    Element.prototype.scrollIntoView = originalScrollIntoView;
  }
});
