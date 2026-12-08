import crypto from "crypto";
import { safeReturnTo } from "./loginUrl";

export { loginUrlFor, safeReturnTo } from "./loginUrl";

/**
 * Server-side state for one authorization-code login. It travels in a signed,
 * httpOnly cookie, so the PKCE verifier never reaches the browser's scripts or
 * the identity provider, and the callback only accepts the `state` that this
 * browser started.
 */
export type LoginTransaction = {
  state: string;
  verifier: string;
  returnTo: string;
  /** Expiry, in milliseconds since the epoch. */
  exp: number;
};

export const LOGIN_TRANSACTION_TTL_MS = 10 * 60 * 1000;

const base64url = (input: Buffer): string =>
  input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const randomToken = (bytes = 32): string =>
  base64url(crypto.randomBytes(bytes));

/** S256 code challenge for a PKCE verifier (RFC 7636). */
export const codeChallengeFor = (verifier: string): string =>
  base64url(crypto.createHash("sha256").update(verifier).digest());

const sign = (data: string, secret: string): string =>
  base64url(crypto.createHmac("sha256", secret).update(data).digest());

export const createLoginTransaction = (
  returnTo: string,
  now = Date.now()
): LoginTransaction => ({
  state: randomToken(),
  verifier: randomToken(),
  returnTo,
  exp: now + LOGIN_TRANSACTION_TTL_MS,
});

export const serializeLoginTransaction = (
  tx: LoginTransaction,
  secret: string
): string => {
  const data = base64url(Buffer.from(JSON.stringify(tx), "utf8"));
  return `${data}.${sign(data, secret)}`;
};

/** Returns the transaction, or undefined when it's missing, forged or expired. */
export const parseLoginTransaction = (
  value: string | undefined,
  secret: string,
  now = Date.now()
): LoginTransaction | undefined => {
  if (!value || typeof value !== "string") {
    return undefined;
  }
  const [data, signature] = value.split(".");
  if (!data || !signature) {
    return undefined;
  }
  const expected = Buffer.from(sign(data, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return undefined;
  }
  try {
    const tx = JSON.parse(
      Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    ) as LoginTransaction;
    if (
      typeof tx?.state !== "string" ||
      typeof tx?.verifier !== "string" ||
      typeof tx?.exp !== "number" ||
      tx.exp < now
    ) {
      return undefined;
    }
    return { ...tx, returnTo: safeReturnTo(tx.returnTo) };
  } catch {
    return undefined;
  }
};

/** Constant-time comparison of the `state` sent back by the provider. */
export const stateMatches = (expected: string, actual: unknown): boolean => {
  if (typeof actual !== "string") {
    return false;
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Reads one cookie, whether or not cookie-parser ran for this route. */
export const readCookie = (req: any, name: string): string | undefined => {
  if (req?.cookies && typeof req.cookies[name] === "string") {
    return req.cookies[name];
  }
  const header: string = req?.headers?.cookie || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) {
      continue;
    }
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
};
