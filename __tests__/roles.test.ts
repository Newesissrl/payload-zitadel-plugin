import type { Payload } from "mzinga";
import payload from "mzinga";
import { ZitadelStrategy } from "../src/strategies/ZitadelStrategy";
import {
  extractProviderRoles,
  getByPath,
  mapRoles,
  readRolesSourceConfig,
  rolesFromClaimValue,
} from "../src/utils/roles";

jest.mock("mzinga");

const ROLES_ENV = [
  "OIDC_ROLES_SOURCE",
  "OIDC_ROLES_CLAIM",
  "OIDC_ROLES_MAPPING",
  "OIDC_MISSING_ROLES_POLICY",
];

describe("roles utils", () => {
  describe("readRolesSourceConfig", () => {
    it("defaults to the Zitadel metadata", () => {
      expect(readRolesSourceConfig({}, {})).toEqual({
        source: "zitadel-metadata",
        claim: undefined,
        mapping: undefined,
      });
    });
    it("reads the environment", () => {
      expect(
        readRolesSourceConfig(
          {},
          {
            OIDC_ROLES_SOURCE: "claim",
            OIDC_ROLES_CLAIM: "realm_access.roles",
            OIDC_ROLES_MAPPING: '{"realm-admin":"admin"}',
          }
        )
      ).toEqual({
        source: "claim",
        claim: "realm_access.roles",
        mapping: { "realm-admin": "admin" },
      });
    });
    it("prefers plugin options over the environment", () => {
      expect(
        readRolesSourceConfig(
          { source: "claim", claim: "groups" },
          { OIDC_ROLES_SOURCE: "zitadel-metadata", OIDC_ROLES_CLAIM: "x" }
        )
      ).toMatchObject({ source: "claim", claim: "groups" });
    });
    it("falls back to the default and warns on invalid values", () => {
      const warn = jest.fn();
      const config = readRolesSourceConfig(
        {},
        { OIDC_ROLES_SOURCE: "ldap", OIDC_ROLES_MAPPING: "not-json" },
        { warn }
      );
      expect(config.source).toBe("zitadel-metadata");
      expect(config.mapping).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
    });
    it("warns when the claim source has no claim", () => {
      const warn = jest.fn();
      readRolesSourceConfig({}, { OIDC_ROLES_SOURCE: "claim" }, { warn });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("OIDC_ROLES_CLAIM")
      );
    });
  });

  describe("getByPath", () => {
    it("reads nested paths", () => {
      expect(
        getByPath({ resource_access: { app: { roles: ["a"] } } }, "resource_access.app.roles")
      ).toEqual(["a"]);
    });
    it("reads keys containing dots or colons as a whole", () => {
      expect(getByPath({ "a.b": 1 }, "a.b")).toBe(1);
      expect(
        getByPath({ "urn:zitadel:iam:org:project:roles": { x: {} } }, "urn:zitadel:iam:org:project:roles")
      ).toEqual({ x: {} });
    });
    it("returns undefined for missing paths", () => {
      expect(getByPath({}, "a.b")).toBeUndefined();
      expect(getByPath(undefined, "a")).toBeUndefined();
    });
  });

  describe("rolesFromClaimValue", () => {
    it("accepts arrays, lists, JSON strings and role objects", () => {
      expect(rolesFromClaimValue(["admin", " editor", "admin", 3])).toEqual([
        "admin",
        "editor",
      ]);
      expect(rolesFromClaimValue("admin, editor")).toEqual(["admin", "editor"]);
      expect(rolesFromClaimValue('["admin","editor"]')).toEqual([
        "admin",
        "editor",
      ]);
      expect(
        rolesFromClaimValue({ admin: { "123": "org.example" }, editor: {} })
      ).toEqual(["admin", "editor"]);
      expect(rolesFromClaimValue(undefined)).toEqual([]);
      expect(rolesFromClaimValue(42)).toEqual([]);
    });
  });

  describe("mapRoles", () => {
    it("translates mapped roles and passes the others through", () => {
      expect(
        mapRoles(["realm-admin", "staff", "editor"], {
          "realm-admin": "admin",
          staff: ["editor", "public"],
        })
      ).toEqual(["admin", "editor", "public"]);
    });
    it("returns the roles unchanged without a mapping", () => {
      expect(mapRoles(["a"], undefined)).toEqual(["a"]);
    });
  });

  describe("extractProviderRoles", () => {
    it("reads Keycloak realm roles", () => {
      expect(
        extractProviderRoles(
          { realm_access: { roles: ["offline_access", "mzinga-editor"] } },
          {
            source: "claim",
            claim: "realm_access.roles",
            mapping: { "mzinga-editor": "editor" },
          }
        )
      ).toEqual(["offline_access", "editor"]);
    });
    it("reads Zitadel project roles", () => {
      expect(
        extractProviderRoles(
          {
            "urn:zitadel:iam:org:project:roles": {
              admin: { "1": "org.example" },
            },
          },
          { source: "claim", claim: "urn:zitadel:iam:org:project:roles" }
        )
      ).toEqual(["admin"]);
    });
    it("reads the Zitadel metadata by default", () => {
      expect(
        extractProviderRoles(
          { "urn:zitadel:iam:user:metadata": { roles: btoa("admin,editor") } },
          { source: "zitadel-metadata" }
        )
      ).toEqual(["admin", "editor"]);
    });
    it("returns nothing for the claim source without a claim", () => {
      expect(extractProviderRoles({ roles: ["admin"] }, { source: "claim" })).toEqual(
        []
      );
    });
  });
});

describe("ZitadelStrategy with a configurable roles source", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    for (const key of ROLES_ENV) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });
  const rolesField = {
    name: "roles",
    type: "select",
    hasMany: true,
    defaultValue: ["public"],
    options: ["admin", "editor", "public"],
  };
  const buildStrategy = (options = {}) =>
    new ZitadelStrategy(
      {
        ...payload,
        collections: { users: { config: { fields: [rolesField] } } },
      } as unknown as Payload,
      "users",
      [],
      { level: "silent" },
      options
    );

  it("uses OIDC_ROLES_* from the environment (Keycloak client roles)", () => {
    process.env.OIDC_ROLES_SOURCE = "claim";
    process.env.OIDC_ROLES_CLAIM = "resource_access.mzinga.roles";
    process.env.OIDC_ROLES_MAPPING = '{"content-manager":"editor"}';
    const strategy = buildStrategy();
    expect(
      strategy.extractRoles({
        sub: "1",
        resource_access: { mzinga: { roles: ["content-manager", "uma"] } },
      })
    ).toEqual(["editor"]);
  });

  it("uses plugin options over the environment", () => {
    process.env.OIDC_ROLES_SOURCE = "zitadel-metadata";
    const strategy = buildStrategy({
      roles: { source: "claim", claim: "groups" },
    });
    expect(strategy.extractRoles({ sub: "1", groups: ["admin"] })).toEqual([
      "admin",
    ]);
  });

  it("keeps the metadata source as the default", () => {
    const strategy = buildStrategy();
    expect(
      strategy.extractRoles({
        sub: "1",
        groups: ["admin"],
        "urn:zitadel:iam:user:metadata": { roles: btoa("editor") },
      })
    ).toEqual(["editor"]);
  });

  it("applies the missing roles policy to the claim source", () => {
    const strategy = buildStrategy({
      missingRolesPolicy: "default",
      roles: { source: "claim", claim: "groups" },
    });
    expect(strategy.extractRoles({ sub: "1" })).toEqual(["public"]);
  });
});
