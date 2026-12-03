/**
 * Identity-provider-neutral role extraction.
 *
 * Two sources are supported:
 * - `zitadel-metadata` (default): the Zitadel user metadata key `roles`,
 *   base64-encoded, holding a comma-separated list or a JSON array. This is
 *   the behaviour of earlier versions.
 * - `claim`: any claim in the userinfo response, addressed by a path. Works
 *   with any OIDC provider, for example:
 *   - Zitadel project roles: `urn:zitadel:iam:org:project:roles`
 *   - Keycloak realm roles: `realm_access.roles`
 *   - Keycloak client roles: `resource_access.<client-id>.roles`
 *   - providers exposing groups: `groups`
 *
 * A claim value can be an array of strings, a comma-separated string, a JSON
 * array in a string, or an object whose keys are the roles (Zitadel's project
 * roles format). An optional mapping translates provider roles to Mzinga roles.
 */
export type RolesSource = "zitadel-metadata" | "claim";

export type RolesMapping = Record<string, string | string[]>;

export type RolesSourceConfig = {
  source: RolesSource;
  /** Claim path, required when `source` is `claim`. */
  claim?: string;
  /** Provider role → Mzinga role(s). Unmapped roles pass through unchanged. */
  mapping?: RolesMapping;
};

export const ZITADEL_METADATA_CLAIM = "urn:zitadel:iam:user:metadata";

const ROLES_SOURCES: RolesSource[] = ["zitadel-metadata", "claim"];

export type RolesLogger = { warn: (msg: string) => void };

/**
 * Reads the configuration from plugin options, falling back to environment
 * variables:
 * - `OIDC_ROLES_SOURCE`: `zitadel-metadata` (default) or `claim`
 * - `OIDC_ROLES_CLAIM`: claim path, for `claim`
 * - `OIDC_ROLES_MAPPING`: JSON object, e.g. `{"realm-admin":"admin","staff":["editor"]}`
 */
export const readRolesSourceConfig = (
  options: Partial<RolesSourceConfig> = {},
  env: Record<string, string | undefined> = process.env,
  logger?: RolesLogger
): RolesSourceConfig => {
  const rawSource = (options.source || env.OIDC_ROLES_SOURCE || "")
    .trim()
    .toLowerCase();
  let source: RolesSource = "zitadel-metadata";
  if (rawSource) {
    if (ROLES_SOURCES.includes(rawSource as RolesSource)) {
      source = rawSource as RolesSource;
    } else {
      logger?.warn(
        `Unknown roles source '${rawSource}': using 'zitadel-metadata'`
      );
    }
  }
  const claim = (options.claim || env.OIDC_ROLES_CLAIM || "").trim();
  if (source === "claim" && !claim) {
    logger?.warn(
      "Roles source 'claim' needs OIDC_ROLES_CLAIM: no roles will be read"
    );
  }
  let mapping = options.mapping;
  if (!mapping && env.OIDC_ROLES_MAPPING) {
    try {
      const parsed = JSON.parse(env.OIDC_ROLES_MAPPING);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        mapping = parsed;
      } else {
        logger?.warn("OIDC_ROLES_MAPPING must be a JSON object: ignored");
      }
    } catch {
      logger?.warn("OIDC_ROLES_MAPPING is not valid JSON: ignored");
    }
  }
  return { source, claim: claim || undefined, mapping };
};

/**
 * Reads a value by path. The whole path is tried as a key first, so claim
 * names containing dots still work; otherwise it's split on dots.
 */
export const getByPath = (obj: unknown, path: string): unknown => {
  if (!obj || typeof obj !== "object" || !path) {
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(obj, path)) {
    return (obj as Record<string, unknown>)[path];
  }
  return path.split(".").reduce<unknown>((current, key) => {
    if (current && typeof current === "object") {
      return (current as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
};

const unique = (values: string[]) => Array.from(new Set(values));

const cleanStrings = (values: unknown[]): string[] =>
  unique(
    values
      .filter((v) => typeof v === "string")
      .map((v) => (v as string).replace(/"/g, "").trim())
      .filter(Boolean)
  );

/** Normalises a list given as a JSON array string or comma-separated string. */
export const parseRoleList = (value: string, logger?: RolesLogger): string[] => {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? cleanStrings(parsed) : [];
    } catch {
      logger?.warn("Cannot parse roles as a JSON array");
      return [];
    }
  }
  return cleanStrings(trimmed.split(","));
};

/** Normalises any supported claim value to a list of role names. */
export const rolesFromClaimValue = (
  value: unknown,
  logger?: RolesLogger
): string[] => {
  if (Array.isArray(value)) {
    return cleanStrings(value);
  }
  if (typeof value === "string") {
    return parseRoleList(value, logger);
  }
  if (value && typeof value === "object") {
    // Zitadel project roles: { "<role>": { "<orgId>": "<orgDomain>" } }
    return cleanStrings(Object.keys(value));
  }
  return [];
};

/** Zitadel `roles` metadata: base64 of a comma-separated list or JSON array. */
export const rolesFromZitadelMetadata = (
  userinfo: Record<string, any>,
  logger?: RolesLogger
): string[] => {
  const encoded = userinfo?.[ZITADEL_METADATA_CLAIM]?.roles;
  if (!encoded || typeof encoded !== "string") {
    return [];
  }
  let decoded: string;
  try {
    decoded = atob(encoded);
  } catch {
    logger?.warn("Cannot decode 'roles' metadata: not valid base64");
    return [];
  }
  return parseRoleList(decoded, logger);
};

/** Applies the mapping. Roles without a mapping pass through unchanged. */
export const mapRoles = (roles: string[], mapping?: RolesMapping): string[] => {
  if (!mapping) {
    return roles;
  }
  return unique(
    roles.flatMap((role) => {
      if (!Object.prototype.hasOwnProperty.call(mapping, role)) {
        return [role];
      }
      return ([] as string[])
        .concat(mapping[role])
        .filter((r) => typeof r === "string" && r.trim())
        .map((r) => r.trim());
    })
  );
};

/** Provider roles, mapped to Mzinga role names (not yet filtered). */
export const extractProviderRoles = (
  userinfo: Record<string, any>,
  config: RolesSourceConfig,
  logger?: RolesLogger
): string[] => {
  const roles =
    config.source === "claim"
      ? config.claim
        ? rolesFromClaimValue(getByPath(userinfo, config.claim), logger)
        : []
      : rolesFromZitadelMetadata(userinfo, logger);
  return mapRoles(roles, config.mapping);
};
