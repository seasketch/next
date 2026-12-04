import { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ExportLayerInventoryModal from "./ExportLayerInventoryModal";

jest.mock("@auth0/auth0-react", () => ({
  useAuth0: () => ({
    getAccessTokenSilently: jest.fn(),
  }),
}));

jest.mock("react-i18next", () => {
  const flatten = (node: any): any => {
    if (node == null || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return node;
    if (Array.isArray(node)) return node.map(flatten);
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
      t: (key: string) => key,
    }),
    Trans: ({ children }: { children: ReactNode }) => <>{flatten(children)}</>,
  };
});

jest.mock("../../getSlug", () => () => "mpatt");

jest.mock("../../components/GlobalErrorHandler", () => ({
  useGlobalErrorHandler: () => jest.fn(),
}));

jest.mock("../../components/Modal", () => ({
  __esModule: true,
  default: ({
    title,
    children,
  }: {
    title: string;
    children: ReactNode;
  }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));

test("ExportLayerInventoryModal links directly to the API keys anchor in project settings", () => {
  render(
    <MemoryRouter>
      <ExportLayerInventoryModal onRequestClose={() => undefined} />
    </MemoryRouter>
  );

  const settingsLink = screen.getByRole("link", {
    name: /project settings screen/i,
  });
  expect(settingsLink).toHaveAttribute("href", "/mpatt/admin#api-keys");
});
