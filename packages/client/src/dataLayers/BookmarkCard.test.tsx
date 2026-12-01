import { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import BookmarkCard from "./BookmarkCard";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

function card(props: { pending: boolean; imageId?: string }) {
  return (
    <BookmarkCard
      labelledBy="bookmark-title"
      pending={props.pending}
      failed={false}
      imageId={props.imageId}
      onClose={() => undefined}
    >
      <div id="bookmark-title" />
    </BookmarkCard>
  );
}

test("says the screenshot service is rendering while no image exists yet", () => {
  render(card({ pending: true }));
  expect(screen.getByText("Rendering map image…")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toBeInTheDocument();
});

test("shows only a spinner while an existing image is still downloading", () => {
  render(card({ pending: false, imageId: "bookmark-images/already-made" }));
  expect(screen.queryByText("Rendering map image…")).not.toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Loading" })).toBeInTheDocument();
});

test("renders a locked banner without an image, spinner, or download/expand buttons", () => {
  render(
    <BookmarkCard
      labelledBy="bookmark-title"
      pending={true}
      failed={false}
      imageId="bookmark-images/should-not-render"
      standIn="data:image/png;base64,secret"
      onDownload={() => undefined}
      locked={{
        heading: "Restricted layer",
        description: "Access to this layer is limited to authorized accounts.",
      }}
      onClose={() => undefined}
    >
      {/* eslint-disable-next-line i18next/no-literal-string */}
      <div id="bookmark-title">Protected Reefs</div>
    </BookmarkCard>
  );
  expect(screen.getByText("Restricted layer")).toBeInTheDocument();
  expect(
    screen.getByText("Access to this layer is limited to authorized accounts.")
  ).toBeInTheDocument();
  expect(screen.queryByText("Rendering map image…")).not.toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "View full size" })
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Download image" })
  ).not.toBeInTheDocument();
});

test("reopening a bookmark card whose preview image already loaded does not flash a loading spinner", () => {
  const { unmount } = render(
    card({ pending: false, imageId: "bookmark-images/cached-preview" })
  );
  expect(
    screen.getByRole("progressbar", { name: "Loading" })
  ).toBeInTheDocument();

  const img = document.querySelector("img");
  expect(img).not.toBeNull();
  fireEvent.load(img!);
  expect(
    screen.queryByRole("progressbar", { name: "Loading" })
  ).not.toBeInTheDocument();

  unmount();

  render(card({ pending: false, imageId: "bookmark-images/cached-preview" }));
  expect(
    screen.queryByRole("progressbar", { name: "Loading" })
  ).not.toBeInTheDocument();
});
