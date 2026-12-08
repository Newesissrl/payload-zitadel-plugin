// Browser-safe helpers: no Node.js modules here, the admin bundle imports this file.

/** Only same-site relative paths are allowed, to avoid open redirects. */
export const safeReturnTo = (value: unknown): string => {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return "/";
  }
  if (value.startsWith("//") || value.startsWith("/\\") || /[\r\n]/.test(value)) {
    return "/";
  }
  return value;
};

/** The login route is the sibling `login` path of the redirect URI. */
export const loginUrlFor = (redirectUri: string): string | undefined => {
  try {
    return new URL("login", redirectUri).toString();
  } catch {
    return undefined;
  }
};
