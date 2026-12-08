import { ZitadelRoutes } from "../src/routes";
import {
  codeChallengeFor,
  createLoginTransaction,
  loginUrlFor,
  parseLoginTransaction,
  readCookie,
  safeReturnTo,
  serializeLoginTransaction,
  stateMatches,
} from "../src/utils/loginTransaction";

jest.mock("mzinga", () => ({ __esModule: true, default: { secret: "" } }));

const SECRET = "test-secret";
const REDIRECT = "https://backoffice.example.test/oauth/zitadel/callback";

type Handler = (req: any, res: any) => any;

const makeApp = () => {
  const routes: Record<string, Handler> = {};
  return {
    routes,
    get: jest.fn((path: string, handler: Handler) => {
      routes[path] = handler;
    }),
  };
};

const makeRes = () => {
  const res: any = { headers: {}, cookies: {}, cleared: [] };
  res.status = jest.fn((s) => ((res.statusCode = s), res));
  res.set = jest.fn((k, v) => ((res.headers[k.toLowerCase()] = v), res));
  res.type = jest.fn((t) => ((res.contentType = t), res));
  res.send = jest.fn((b) => ((res.body = b), res));
  res.cookie = jest.fn((name, value, options) => {
    res.cookies[name] = { value, options };
    return res;
  });
  res.clearCookie = jest.fn((name) => (res.cleared.push(name), res));
  res.redirect = jest.fn((status, url) => {
    res.statusCode = status;
    res.location = url;
    return res;
  });
  return res;
};

const ENV = {
  PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI: REDIRECT,
  PAYLOAD_PUBLIC_ZITADEL_AUTHORIZE_ENDPOINT: "https://idp.example.test/oauth/v2/authorize",
  PAYLOAD_PUBLIC_ZITADEL_TOKEN_ENDPOINT: "https://idp.example.test/oauth/v2/token",
  PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID: "client-1",
  PAYLOAD_PUBLIC_ZITADEL_ORGANIZATION_ID: "org-1",
};

describe("ZitadelRoutes", () => {
  const OLD_ENV = process.env;
  let app: ReturnType<typeof makeApp>;

  beforeEach(() => {
    process.env = { ...OLD_ENV, ...ENV };
    (fetch as any).resetMocks();
    app = makeApp();
    ZitadelRoutes(app as any, { level: "silent" }, { secret: SECRET });
  });
  afterAll(() => {
    process.env = OLD_ENV;
  });

  const login = (query: any = {}) => {
    const res = makeRes();
    app.routes["/oauth/zitadel/login"]({ query }, res);
    return res;
  };
  const callback = (query: any, cookie?: string) => {
    const res = makeRes();
    const req = { query, headers: { cookie: cookie ? `other=1; idp_token_tx=${encodeURIComponent(cookie)}` : "" } };
    return Promise.resolve(app.routes["/oauth/zitadel/callback"](req, res)).then(() => res);
  };

  it("registers the login route next to the callback", () => {
    expect(Object.keys(app.routes).sort()).toEqual(["/oauth/zitadel/callback", "/oauth/zitadel/login"]);
  });

  it("starts the flow with S256 PKCE and a state bound to a signed cookie", () => {
    const res = login({ returnTo: "/admin/collections/stories" });
    expect(res.statusCode).toBe(302);
    const url = new URL(res.location);
    expect(url.origin + url.pathname).toBe(ENV.PAYLOAD_PUBLIC_ZITADEL_AUTHORIZE_ENDPOINT);
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain("urn:zitadel:iam:org:id:org-1");
    const cookie = res.cookies.idp_token_tx;
    expect(cookie.options).toEqual(expect.objectContaining({ httpOnly: true, sameSite: "lax" }));
    const tx = parseLoginTransaction(cookie.value, SECRET);
    expect(tx.state).toBe(url.searchParams.get("state"));
    expect(codeChallengeFor(tx.verifier)).toBe(url.searchParams.get("code_challenge"));
    expect(tx.returnTo).toBe("/admin/collections/stories");
    // The verifier never appears in the authorization request.
    expect(res.location).not.toContain(tx.verifier);
  });

  it("never redirects to another site after login", () => {
    for (const returnTo of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      const tx = parseLoginTransaction(login({ returnTo }).cookies.idp_token_tx.value, SECRET);
      expect(tx.returnTo).toBe("/");
    }
  });

  it("answers provider errors with fixed plain text, without echoing the request", async () => {
    const res = await callback({
      state: "x",
      error: "access_denied",
      error_description: "<script>alert(document.cookie)</script>",
    });
    expect(res.statusCode).toBe(400);
    expect(res.contentType).toBe("text/plain");
    expect(res.body).not.toContain("<script>");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a callback without the login cookie (login CSRF)", async () => {
    const res = await callback({ state: "attacker-state", code: "attacker-code" });
    expect(res.statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a state that doesn't match the cookie", async () => {
    const tx = createLoginTransaction("/");
    const res = await callback({ state: "other", code: "c" }, serializeLoginTransaction(tx, SECRET));
    expect(res.statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a cookie signed with another key or expired", async () => {
    const tx = createLoginTransaction("/");
    let res = await callback({ state: tx.state, code: "c" }, serializeLoginTransaction(tx, "other-key"));
    expect(res.statusCode).toBe(400);
    const expired = { ...tx, exp: Date.now() - 1 };
    res = await callback({ state: tx.state, code: "c" }, serializeLoginTransaction(expired, SECRET));
    expect(res.statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("exchanges the code with the verifier from the cookie and sets the session cookie", async () => {
    (fetch as any).mockResponseOnce(JSON.stringify({ access_token: "at-1", expires_in: 3600 }));
    const tx = createLoginTransaction("/admin");
    const res = await callback({ state: tx.state, code: "code-1" }, serializeLoginTransaction(tx, SECRET));
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe(ENV.PAYLOAD_PUBLIC_ZITADEL_TOKEN_ENDPOINT);
    const body = new URLSearchParams(init.body);
    expect(body.get("code")).toBe("code-1");
    expect(body.get("code_verifier")).toBe(tx.verifier);
    expect(body.get("client_id")).toBe("client-1");
    expect(res.cookies.idp_token.value).toBe("at-1");
    expect(res.cookies.idp_token.options).toEqual(expect.objectContaining({ httpOnly: true, maxAge: 3600000 }));
    expect(res.cleared).toContain("idp_token_tx");
    expect(res.statusCode).toBe(302);
    expect(res.location).toBe("/admin");
  });

  it("answers a refused token request with a fixed message", async () => {
    (fetch as any).mockResponseOnce(JSON.stringify({ error: "invalid_grant", error_description: "<b>x</b>" }));
    const tx = createLoginTransaction("/");
    const res = await callback({ state: tx.state, code: "c" }, serializeLoginTransaction(tx, SECRET));
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("<b>");
    expect(res.cookies.idp_token).toBeUndefined();
  });

  it("answers an unreachable token endpoint with 502", async () => {
    (fetch as any).mockRejectOnce(new Error("ECONNREFUSED"));
    const tx = createLoginTransaction("/");
    const res = await callback({ state: tx.state, code: "c" }, serializeLoginTransaction(tx, SECRET));
    expect(res.statusCode).toBe(502);
  });

  it("refuses to start a login without a signing secret", () => {
    const noSecretApp = makeApp();
    ZitadelRoutes(noSecretApp as any, { level: "silent" });
    const res = makeRes();
    noSecretApp.routes["/oauth/zitadel/login"]({ query: {} }, res);
    expect(res.statusCode).toBe(500);
    expect(res.cookies.idp_token_tx).toBeUndefined();
  });
});

describe("login transaction helpers", () => {
  it("derives the login URL from the redirect URI", () => {
    expect(loginUrlFor(REDIRECT)).toBe("https://backoffice.example.test/oauth/zitadel/login");
    expect(loginUrlFor("not a url")).toBeUndefined();
  });
  it("compares states safely", () => {
    expect(stateMatches("abc", "abc")).toBe(true);
    expect(stateMatches("abc", "abd")).toBe(false);
    expect(stateMatches("abc", ["abc"])).toBe(false);
  });
  it("accepts only relative return paths", () => {
    expect(safeReturnTo("/admin")).toBe("/admin");
    expect(safeReturnTo("/a\r\nSet-Cookie: x")).toBe("/");
  });
  it("reads cookies with or without cookie-parser", () => {
    expect(readCookie({ cookies: { a: "1" } }, "a")).toBe("1");
    expect(readCookie({ headers: { cookie: "x=1; a=%2Fv" } }, "a")).toBe("/v");
    expect(readCookie({ headers: {} }, "a")).toBeUndefined();
  });
});
