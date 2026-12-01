import { AnimatePresence } from "framer-motion";
import { useHistory, useRouteMatch } from "react-router-dom";
import MapBookmarkDetailsOverlay from "../components/MapBookmarkDetailsOverlay";
import getSlug from "../getSlug";

export default function BookmarkLinkRoute() {
  const slug = getSlug();
  const history = useHistory();
  const match = useRouteMatch<{ bookmarkId: string }>(
    `/${slug}/bookmarks/:bookmarkId`
  );
  const bookmarkId = match?.params.bookmarkId;
  return (
    <AnimatePresence>
      {bookmarkId ? (
        <MapBookmarkDetailsOverlay
          key={bookmarkId}
          bookmarkId={bookmarkId}
          onRequestClose={() => {
            history.replace(`/${slug}/app`);
          }}
        />
      ) : null}
    </AnimatePresence>
  );
}
