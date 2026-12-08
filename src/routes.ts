import type { CookieOptions, Express, Request, Response } from "express";
import payload from "mzinga";
import { pino } from "pino";
import {
  codeChallengeFor,
  createLoginTransaction,
  LOGIN_TRANSACTION_TTL_MS,
  loginUrlFor,
  parseLoginTransaction,
  readCookie,
  safeReturnTo,
  serializeLoginTransaction,
  stateMatches,
} from "./utils/loginTransaction";

export const DEFAULT_SCOPE = "openid email profile urn:zitadel:iam:user:metadata";

export type ZitadelRoutesOptions = {
  /** Key used to sign the login cookie. Defaults to the Mzinga secret. */
  secret?: string;
  authorizeEndpoint?: string;
  tokenEndpoint?: string;
  clientID?: string;
  redirectUri?: string;
  scope?: string;
  organizationId?: string;
};

/** Keeps provider-supplied text out of log injection: one line, bounded. */
const forLog = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^\x20-\x7e]/g, " ")
    .slice(0, 200);

const sendLoginError = (res: Response, status: number, message: string) => {
  res
    .status(status)
    .set("Cache-Control", "no-store")
    .set("X-Content-Type-Options", "nosniff")
    .type("text/plain")
    .send(message);
};

export const ZitadelRoutes = (
  app: Express,
  loggerOptions?: any,
  options: ZitadelRoutesOptions = {}
) => {
  const logger = pino({
    name: "zitadel-routes",
    level: process.env.PAYLOAD_LOG_LEVEL || "debug",
    ...loggerOptions,
  });
  const redirectUri =
    options.redirectUri || process.env.PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI;
  const zitadelRedirectURL = new URL(redirectUri);
  const loginURL = new URL(loginUrlFor(zitadelRedirectURL.toString()));
  const cookieName =
    process.env.PAYLOAD_PUBLIC_ZITADEL_COOKIE_NAME || "idp_token";
  const txCookieName = `${cookieName}_tx`;
  const cookieBase: CookieOptions = {
    httpOnly: true,
    sameSite: (process.env.PAYLOAD_PUBLIC_ZITADEL_COOKIE_SAMESITE ||
      "lax") as any,
    secure: Boolean(process.env.PAYLOAD_PUBLIC_ZITADEL_COOKIE_SECURE || false),
    domain: process.env.PAYLOAD_PUBLIC_COOKIE_DOMAIN,
    path: "/",
  };
  // The transaction cookie must survive the top-level redirect back from the
  // provider, which "strict" would drop.
  const txCookieOptions: CookieOptions = {
    ...cookieBase,
    sameSite: "lax",
    maxAge: LOGIN_TRANSACTION_TTL_MS,
  };
  const getSecret = (): string | undefined => options.secret || payload?.secret;

  app.get(loginURL.pathname, (req: Request, res: Response) => {
    const authorizeEndpoint =
      options.authorizeEndpoint ||
      process.env.PAYLOAD_PUBLIC_ZITADEL_AUTHORIZE_ENDPOINT;
    const clientID =
      options.clientID || process.env.PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID;
    const secret = getSecret();
    if (!authorizeEndpoint || !clientID || !secret) {
      logger.error(
        "Login is not configured: the authorize endpoint, client ID or secret is missing"
      );
      sendLoginError(res, 500, "Login is not available.");
      return;
    }
    const tx = createLoginTransaction(safeReturnTo(req.query?.returnTo));
    const organizationId =
      options.organizationId ||
      process.env.PAYLOAD_PUBLIC_ZITADEL_ORGANIZATION_ID;
    const scope = [
      options.scope || process.env.PAYLOAD_PUBLIC_OIDC_SCOPE || DEFAULT_SCOPE,
      organizationId ? `urn:zitadel:iam:org:id:${organizationId}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    const url = new URL(authorizeEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("client_id", clientID);
    url.searchParams.set("redirect_uri", zitadelRedirectURL.toString());
    url.searchParams.set("scope", scope);
    url.searchParams.set("state", tx.state);
    url.searchParams.set("code_challenge", codeChallengeFor(tx.verifier));
    url.searchParams.set("code_challenge_method", "S256");
    res.cookie(txCookieName, serializeLoginTransaction(tx, secret), txCookieOptions);
    res.set("Cache-Control", "no-store");
    res.redirect(302, url.toString());
  });

  app.get(zitadelRedirectURL.pathname, async (req: Request, res: Response) => {
    const { code, state, error } = req.query;
    const secret = getSecret();
    const tx = secret
      ? parseLoginTransaction(readCookie(req, txCookieName), secret)
      : undefined;
    res.clearCookie(txCookieName, { ...txCookieOptions, maxAge: undefined });
    if (error) {
      logger.error(
        `The identity provider returned an error: ${forLog(error)} (${forLog(
          req.query.error_description
        )})`
      );
      sendLoginError(res, 400, "Login failed. Go back and try again.");
      return;
    }
    if (!tx || !stateMatches(tx.state, state)) {
      logger.warn("Login callback with a missing, expired or mismatched state");
      sendLoginError(
        res,
        400,
        "Login failed: the login session expired or is invalid. Go back and try again."
      );
      return;
    }
    if (typeof code !== "string" || !code) {
      sendLoginError(res, 400, "Login failed. Go back and try again.");
      return;
    }
    const tokenEndpoint =
      options.tokenEndpoint || process.env.PAYLOAD_PUBLIC_ZITADEL_TOKEN_ENDPOINT;
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: zitadelRedirectURL.toString(),
      client_id:
        options.clientID || process.env.PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID || "",
      code_verifier: tx.verifier,
    });
    let json: any;
    try {
      logger.debug(`Fetching ${tokenEndpoint}`);
      const response = await fetch(tokenEndpoint, {
        method: "POST",
        body: body.toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
      });
      json = await response.json();
    } catch (err) {
      logger.error(`Token request failed: ${forLog(err?.message || err)}`);
      sendLoginError(res, 502, "Login failed. Try again later.");
      return;
    }
    if (json?.error || !json?.access_token) {
      logger.error(
        `Token request refused: ${forLog(json?.error)} (${forLog(
          json?.error_description
        )})`
      );
      sendLoginError(res, 400, "Login failed. Go back and try again.");
      return;
    }
    logger.debug(
      `Setting "${cookieName}" cookie (maxAge: ${
        +json.expires_in * 1000
      }, domain: ${process.env.PAYLOAD_PUBLIC_COOKIE_DOMAIN}")`
    );
    res.cookie(cookieName, json.access_token, {
      ...cookieBase,
      maxAge: +json.expires_in * 1000,
    });
    res.set("Cache-Control", "no-store");
    res.redirect(302, tx.returnTo);
  });
};
