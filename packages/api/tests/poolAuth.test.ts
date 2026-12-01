import { getPgSettings, setTransactionSessionVariables } from "../src/poolAuth";

describe("poolAuth", () => {
  test("getPgSettings disables PostgreSQL JIT for anonymous, user, and superuser requests", () => {
    expect(getPgSettings({ ip: "127.0.0.1" } as any)).toMatchObject({
      jit: "off",
      role: "anon",
    });

    expect(
      getPgSettings({
        ip: "127.0.0.1",
        projectId: 2,
        user: {
          id: 4,
          superuser: false,
          emailVerified: true,
          canonicalEmail: "admin@example.test",
        },
      } as any)
    ).toMatchObject({
      jit: "off",
      role: "seasketch_user",
      "session.project_id": 2,
      "session.user_id": 4,
      "session.email_verified": true,
      "session.canonical_email": "admin@example.test",
    });

    expect(
      getPgSettings({
        ip: "127.0.0.1",
        user: {
          id: 1,
          superuser: true,
          emailVerified: true,
          canonicalEmail: "super@example.test",
        },
      } as any)
    ).toMatchObject({
      jit: "off",
      role: "seasketch_superuser",
    });
  });

  test("setTransactionSessionVariables applies role, session.*, and jit settings", async () => {
    const queries: Array<{ text: string; params?: any[] }> = [];
    const client = {
      query: async (text: string, params?: any[]) => {
        queries.push({ text, params });
        return { rows: [] };
      },
    } as any;

    await setTransactionSessionVariables(
      getPgSettings({
        ip: "127.0.0.1",
        projectId: 2,
        user: {
          id: 4,
          superuser: false,
          emailVerified: true,
          canonicalEmail: "admin@example.test",
        },
      } as any),
      client
    );

    expect(queries).toContainEqual({
      text: "set role seasketch_user",
      params: undefined,
    });
    expect(queries).toContainEqual({
      text: "select set_config($1, $2, true)",
      params: ["jit", "off"],
    });
    expect(queries).toContainEqual({
      text: "select set_config($1, $2, true)",
      params: ["session.user_id", "4"],
    });
  });
});
