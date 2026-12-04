import { mongooseAdapter } from "@mzinga/db-mongodb";
import { slateEditor } from "@mzinga/richtext-slate";
import { Request } from "express";
import jwt from "jsonwebtoken";
import type { Payload } from "mzinga";
import payload from "mzinga";
import { buildConfig } from "mzinga/config";
import type { PaginatedDocs } from "mzinga/database";
import { ZitadelStrategy } from "../src/strategies/ZitadelStrategy";

jest.mock("mzinga");

describe("ZitadelStrategy", () => {
  let strategy: ZitadelStrategy;
  let protoSuccessMock: any;
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = { ...OLD_ENV }; // Make a copy
  });
  beforeAll(async () => {
    const config = await buildConfig({
      db: mongooseAdapter({ url: "" }),
      editor: slateEditor({}),
      collections: [
        {
          slug: "test-slug",
          fields: [
            {
              name: "firstName",
              type: "text",
              required: true,
            },
            {
              name: "last-Name",
              type: "text",
              required: true,
            },
            {
              name: "locale",
              type: "text",
            },
          ],
        },
      ],
      admin: {
        user: "test-slug",
      },
    });
    strategy = new ZitadelStrategy(
      {
        ...payload,
        config: config,
      } as Payload,
      "test-slug",
      [
        {
          from: "first_name",
          to: "firstName",
        },
        {
          from: "sub",
          to: "lastName",
        },
        {
          from: "role",
          to: "role",
          decode: true,
        },
      ]
    );
    ZitadelStrategy.prototype.success = () => {};
    ZitadelStrategy.prototype.error = () => {};
    process.env.PAYLOAD_PUBLIC_ZITADEL_USER_INFO = "http://localhost:8080";
    protoSuccessMock = jest
      .spyOn(ZitadelStrategy.prototype, "success")
      .mockImplementation();
    jest.spyOn(ZitadelStrategy.prototype, "error").mockImplementation();
    jest
      .spyOn(strategy, "createPassword")
      .mockImplementation(() => "9Xp0a7OrLv613l1aR9k4");
  });
  afterAll(() => {
    jest.restoreAllMocks();
  });
  it("slug should not be null", () => {
    expect(strategy.slug).toBe("test-slug");
  });
  it("name should be 'zitadel'", () => {
    expect(strategy.name).toBe("zitadel");
  });
  describe("authenticate", () => {
    it("should fallback to standard user-pwd login", async () => {
      const req = {
        cookies: {},
        user: {
          id: "test",
        },
      } as unknown as Request;
      await strategy.authenticate(req);
      expect(strategy.success).toHaveBeenCalledWith(req.user);
    });
    it("non-existing user should create a new one", async () => {
      const req = {
        cookies: {
          idp_token: "42",
        },
      } as unknown as Request;
      const user = {
        id: "non-existing-oidc",
        sub: "non-existing-sub",
        email: "non-existing@oidc.com",
        email_verified: true,
      };
      (fetch as any).mockResponseOnce(JSON.stringify(user));
      const spyCreate = jest.spyOn(strategy.ctx, "create").mockResolvedValue({
        ...user,
        password: strategy.createPassword(),
      });
      const spyFind = jest
        .spyOn(strategy.ctx, "find")
        .mockResolvedValue({ docs: [] } as unknown as PaginatedDocs<any>);
      await strategy.authenticate(req);
      expect(spyFind).toHaveBeenCalledTimes(2);
      expect(spyCreate).toHaveBeenCalledTimes(1);
      expect(protoSuccessMock).toHaveBeenCalledWith({
        id: "non-existing-oidc",
        sub: "non-existing-sub",
        email: "non-existing@oidc.com",
        email_verified: true,
        password: "9Xp0a7OrLv613l1aR9k4",
        collection: "test-slug",
        _strategy: "test-slug-zitadel",
      });
    });
    it("existing user should merge the two", async () => {
      const oidcUser = {
        id: "existing-oidc",
        sub: "existing-sub",
        email: "existing@oidc.com",
      };
      const req = {
        cookies: {
          idp_token: "42",
        },
      } as unknown as Request;
      (fetch as any).mockResponseOnce(JSON.stringify(oidcUser));
      const foundUser = {
        id: "existing-oidc",
        full_name: "Test User",
      };
      const spyFind = jest.spyOn(strategy.ctx, "find").mockResolvedValue({
        docs: [foundUser],
      } as unknown as PaginatedDocs<any>);
      const spyUpdate = jest.spyOn(strategy.ctx, "update").mockResolvedValue({
        ...foundUser,
        ...oidcUser,
      } as unknown as any);
      await strategy.authenticate(req);
      expect(spyFind).toHaveBeenCalledTimes(1);
      expect(spyUpdate).toHaveBeenCalledWith({
        collection: strategy.slug,
        id: foundUser.id,
        data: {
          ...oidcUser,
          lastName: oidcUser.sub,
        },
      });
      expect(protoSuccessMock).toHaveBeenCalledWith({
        id: "existing-oidc",
        sub: "existing-sub",
        email: "existing@oidc.com",
        full_name: "Test User",
        collection: "test-slug",
        _strategy: "test-slug-zitadel",
      });
    });
    it("should remap oidc fields", () => {
      const remappedUser = strategy.remapFields({
        first_name: "Alberto",
        sub: "1234567890",
        additional_field: "my-custom-field",
      }) as any;
      expect(remappedUser.firstName).toBe("Alberto");
      expect(remappedUser.lastName).toBe("1234567890");
      expect(remappedUser.additional_field).toBe("my-custom-field");
    });
    it("should decode remapped field", () => {
      const remappedUser = strategy.remapFields({
        first_name: "Alberto",
        sub: "1234567890",
        role: "Y3VzdG9tLXJvbGU=",
      }) as any;
      expect(remappedUser.role).toBe("custom-role");
    });
  });
  describe("account linking", () => {
    it("should not search by email when the email is not verified", async () => {
      const spyFind = jest
        .spyOn(strategy.ctx, "find")
        .mockResolvedValue({ docs: [] } as unknown as PaginatedDocs<any>);
      await strategy.findUser({
        sub: "1",
        email: "admin@example.com",
        email_verified: false,
      });
      expect(spyFind).toHaveBeenCalledTimes(1);
      expect(spyFind).toHaveBeenCalledWith({
        collection: "test-slug",
        where: { sub: { equals: "1" } },
      });
    });
    it("should not search by email when the email is missing", async () => {
      const spyFind = jest
        .spyOn(strategy.ctx, "find")
        .mockResolvedValue({ docs: [] } as unknown as PaginatedDocs<any>);
      await strategy.findUser({ sub: "1", email_verified: true });
      expect(spyFind).toHaveBeenCalledTimes(1);
    });
    it("should search by email when the email is verified", async () => {
      const spyFind = jest
        .spyOn(strategy.ctx, "find")
        .mockResolvedValue({ docs: [] } as unknown as PaginatedDocs<any>);
      await strategy.findUser({
        sub: "1",
        email: "user@example.com",
        email_verified: true,
      });
      expect(spyFind).toHaveBeenCalledTimes(2);
      expect(spyFind).toHaveBeenLastCalledWith({
        collection: "test-slug",
        where: { email: { equals: "user@example.com" } },
      });
    });
    it("should refuse to log in when userinfo has no sub", async () => {
      const req = {
        cookies: {
          idp_token: "42",
        },
      } as unknown as Request;
      (fetch as any).mockResponseOnce(JSON.stringify({ email: "a@b.c" }));
      const spyFind = jest.spyOn(strategy.ctx, "find");
      spyFind.mockClear();
      protoSuccessMock.mockClear();
      await strategy.authenticate(req);
      expect(spyFind).not.toHaveBeenCalled();
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
    it("should refuse to log in when several users share the same sub", async () => {
      const req = {
        cookies: {
          idp_token: "42",
        },
      } as unknown as Request;
      (fetch as any).mockResponseOnce(JSON.stringify({ sub: "dup" }));
      jest.spyOn(strategy.ctx, "find").mockResolvedValue({
        docs: [{ id: "a" }, { id: "b" }],
      } as unknown as PaginatedDocs<any>);
      const spyUpdate = jest.spyOn(strategy.ctx, "update");
      spyUpdate.mockClear();
      protoSuccessMock.mockClear();
      await strategy.authenticate(req);
      expect(spyUpdate).not.toHaveBeenCalled();
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
  });
  describe("error handling", () => {
    const headerReq = (authorization: string) =>
      ({
        cookies: {},
        get: (name: string) =>
          name.toLowerCase() === "authorization" ? authorization : undefined,
        payload: { secret: "test-secret" },
      }) as unknown as Request;
    const idpReq = () =>
      ({ cookies: { idp_token: "42" } }) as unknown as Request;

    beforeEach(() => {
      protoSuccessMock.mockClear();
    });
    it.each([
      ["a malformed JWT", "JWT not-a-jwt"],
      ["a Bearer token that isn't a Payload token", "Bearer some-idp-access-token"],
    ])("should not throw on %s", async (_, header) => {
      await expect(strategy.authenticate(headerReq(header))).resolves.toBeUndefined();
      expect(protoSuccessMock).toHaveBeenCalledTimes(1);
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
    it("should not throw on an expired Payload token", async () => {
      const expired = jwt.sign(
        { id: "1", collection: "test-slug", exp: Math.floor(Date.now() / 1000) - 60 },
        "test-secret"
      );
      await expect(strategy.authenticate(headerReq(`JWT ${expired}`))).resolves.toBeUndefined();
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
    it("should refuse the login when another user has the unverified email", async () => {
      (fetch as any).mockResponseOnce(
        JSON.stringify({ sub: "new-sub", email: "taken@example.com", email_verified: false })
      );
      jest
        .spyOn(strategy.ctx, "find")
        .mockResolvedValue({ docs: [] } as unknown as PaginatedDocs<any>);
      const duplicate = Object.assign(new Error("The following field is invalid: email"), {
        data: [{ field: "email", message: "A user with the given email is already registered." }],
      });
      jest.spyOn(strategy.ctx, "create").mockRejectedValueOnce(duplicate);
      await expect(strategy.authenticate(idpReq())).resolves.toBeUndefined();
      expect(protoSuccessMock).toHaveBeenCalledTimes(1);
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
    it("should not throw when the userinfo request fails", async () => {
      (fetch as any).mockRejectOnce(new Error("connect ECONNREFUSED"));
      await expect(strategy.authenticate(idpReq())).resolves.toBeUndefined();
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
    it("should not throw when the database fails", async () => {
      (fetch as any).mockResponseOnce(JSON.stringify({ sub: "s", email_verified: true }));
      jest.spyOn(strategy.ctx, "find").mockRejectedValueOnce(new Error("db down"));
      await expect(strategy.authenticate(idpReq())).resolves.toBeUndefined();
      expect(protoSuccessMock).toHaveBeenCalledWith(null);
    });
  });
  describe("roles from metadata", () => {
    const rolesField = {
      name: "roles",
      type: "select",
      hasMany: true,
      defaultValue: ["public"],
      options: ["admin", "editor", { label: "Public", value: "public" }],
    };
    const buildStrategy = (options = {}) =>
      new ZitadelStrategy(
        {
          ...payload,
          collections: {
            "test-slug": { config: { fields: [rolesField] } },
          },
        } as unknown as Payload,
        "test-slug",
        [],
        undefined,
        options
      );
    const withRoles = (value?: string) => ({
      sub: "1",
      "urn:zitadel:iam:user:metadata":
        value === undefined ? {} : { roles: btoa(value) },
    });

    it("should parse a comma-separated list, trimming values", () => {
      expect(buildStrategy().extractRoles(withRoles("admin, editor ,"))).toEqual(
        ["admin", "editor"]
      );
    });
    it("should parse a JSON array", () => {
      expect(
        buildStrategy().extractRoles(withRoles('["admin", "editor"]'))
      ).toEqual(["admin", "editor"]);
    });
    it("should accept quoted comma-separated values", () => {
      expect(buildStrategy().extractRoles(withRoles('"admin","editor"'))).toEqual(
        ["admin", "editor"]
      );
    });
    it("should de-duplicate roles", () => {
      expect(buildStrategy().extractRoles(withRoles("admin,admin"))).toEqual([
        "admin",
      ]);
    });
    it("should drop unknown roles instead of failing", () => {
      const s = buildStrategy();
      const warn = jest.spyOn(s.logger, "warn").mockImplementation();
      expect(s.extractRoles(withRoles("editor,superuser"))).toEqual(["editor"]);
      expect(warn).toHaveBeenCalled();
    });
    it("should keep roles unchanged by default when metadata has no roles", () => {
      expect(buildStrategy().extractRoles(withRoles())).toBeUndefined();
      expect(buildStrategy().extractRoles({ sub: "1" })).toBeUndefined();
    });
    it("should keep roles unchanged by default when no role is known", () => {
      const s = buildStrategy();
      jest.spyOn(s.logger, "warn").mockImplementation();
      expect(s.extractRoles(withRoles("superuser"))).toBeUndefined();
    });
    it("should reset to the default roles with missingRolesPolicy 'default'", () => {
      const s = buildStrategy({ missingRolesPolicy: "default" });
      expect(s.extractRoles(withRoles())).toEqual(["public"]);
    });
    it("should call a defaultValue function with missingRolesPolicy 'default'", () => {
      const s = new ZitadelStrategy(
        {
          ...payload,
          collections: {
            "test-slug": {
              config: {
                fields: [{ ...rolesField, defaultValue: () => ["public"] }],
              },
            },
          },
        } as unknown as Payload,
        "test-slug",
        [],
        undefined,
        { missingRolesPolicy: "default" }
      );
      expect(s.extractRoles({ sub: "1" })).toEqual(["public"]);
    });
    it("should not filter roles when the collection has no roles options", () => {
      expect(strategy.extractRoles(withRoles("anything"))).toEqual([
        "anything",
      ]);
    });
    it("should ignore metadata that is not valid base64", () => {
      const s = buildStrategy();
      jest.spyOn(s.logger, "warn").mockImplementation();
      expect(
        s.extractRoles({
          sub: "1",
          "urn:zitadel:iam:user:metadata": { roles: "%%%" },
        })
      ).toBeUndefined();
    });
  });
});
