import * as Sentry from "@sentry/node";
import { Helpers } from "graphile-worker";
import createBookmarkScreenshot from "../tasks/createBookmarkScreenshot";

// The 90 second timer would outlive the test run.
jest.mock("../src/withTimeout", () => ({
  withTimeout: (_duration: number, callback: unknown) => callback,
}));

jest.mock("../src/auth/jwks", () => ({
  sign: jest.fn(async () => "signed-token"),
}));

jest.mock("../src/screenshotterClient", () => ({
  captureBookmarkScreenshot: jest.fn(async () => ({ id: "image-id" })),
  screenshotPageOrigin: () => "https://client.example",
}));

const BOOKMARK = {
  id: "8f0f4c2e-6d0b-4a53-9b1d-0d6a2f0f6c11",
  map_dimensions: [1280, 800],
  sidebar_state: { open: false, width: 0, isSmall: false },
  project_id: 35,
  user_id: 1001,
  canonical_email: "bookmark.owner@example.com",
};

function fakeHelpers(): Helpers {
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes("canonical_email")) return { rows: [BOOKMARK] };
      if (sql.includes("is_admin")) {
        return { rows: [{ slug: "norway", is_admin: false, group_ids: [] }] };
      }
      if (sql.includes("get_sprite_data_for_screenshot")) {
        return { rows: [{ sprite_images: [] }] };
      }
      if (sql.includes("bookmark_data")) return { rows: [{ bookmark: {} }] };
      return { rows: [] };
    }),
  };
  return {
    withPgClient: async (callback: (c: typeof client) => Promise<unknown>) =>
      callback(client),
  } as unknown as Helpers;
}

/**
 * The scope data an incoming request starts with. The request handler opens
 * its async context the same way, by cloning whatever the process-wide scope
 * holds at that moment.
 */
function scopeExtrasOfNextRequest(): Record<string, unknown> {
  return Sentry.runWithAsyncContext(
    () => Sentry.getCurrentHub().getScope().getScopeData().extra
  );
}

describe("createBookmarkScreenshot and the Sentry scope", () => {
  const transactions: Sentry.Event[] = [];

  beforeAll(() => {
    Sentry.init({
      dsn: "https://public@sentry.invalid/1",
      defaultIntegrations: false,
      tracesSampleRate: 1,
      // Nothing leaves the process. Transactions are recorded and dropped.
      beforeSendTransaction: (event) => {
        transactions.push(event);
        return null;
      },
    });
  });

  afterAll(async () => {
    await Sentry.close();
  });

  test("the bookmark owner's details do not reach later requests", async () => {
    expect(scopeExtrasOfNextRequest()).not.toHaveProperty("bookmark");

    await createBookmarkScreenshot({ id: BOOKMARK.id }, fakeHelpers());

    expect(scopeExtrasOfNextRequest()).not.toHaveProperty("bookmark");
    expect(
      Sentry.getCurrentHub().getScope().getScopeData().extra
    ).not.toHaveProperty("bookmark");
  });

  test("the job's own transaction still carries the bookmark", async () => {
    transactions.length = 0;

    await createBookmarkScreenshot({ id: BOOKMARK.id }, fakeHelpers());

    expect(transactions).toHaveLength(1);
    expect(transactions[0].transaction).toBe("createBookmarkScreenshot");
    expect(transactions[0].extra?.bookmark).toMatchObject({
      id: BOOKMARK.id,
      project_id: BOOKMARK.project_id,
    });
  });
});
