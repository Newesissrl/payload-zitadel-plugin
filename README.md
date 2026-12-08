# payload-zitadel-plugin

Extends `payloadcms` with [Zitadel](https://www.zitadel.com) integration

## Install

`yarn add @newesissrl/payload-zitadel-plugin`
`yarn add cookie-parser`

`mzinga` (`^1.0.5`), `react`, `react-i18next` and `cookie-parser` are peer dependencies: the plugin uses the copies installed by the host application, so only one Mzinga instance is loaded.

## Get Started



### server.ts
```js
const cookieParser = require("cookie-parser");
import { ZitadelRoutes } from "@newesissrl/payload-zitadel-plugin/dist/routes";
....
app.use(cookieParser());
....
await payload.init(....);
ZitadelRoutes(app);
....
```

`ZitadelRoutes` registers two routes on the host of `PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI`:

- the callback, at the redirect URI's path (for example `/oauth/zitadel/callback`);
- the login route, at the sibling `login` path (for example `/oauth/zitadel/login`). The login button links to it.

The login route builds the authorization request on the server: it creates the PKCE verifier and the `state`, keeps them in a short-lived signed httpOnly cookie (`<cookie name>_tx`, 10 minutes), and redirects to the authorize endpoint. The callback accepts only the `state` stored in that cookie and exchanges the code with the stored verifier. The cookie is signed with the Mzinga secret, so call `ZitadelRoutes` after `payload.init`, or pass `{ secret }` as the third argument. An optional `returnTo` query parameter on the login route (a relative path) sets where to go after login.

### PAYLOAD_PUBLIC env variables

```sh
PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI=http://localhost:3030/zitadel/redirect
PAYLOAD_PUBLIC_ZITADEL_TOKEN_ENDPOINT=http://localhost:8080/oauth/v2/token
PAYLOAD_PUBLIC_ZITADEL_USER_INFO=http://localhost:8080/oidc/v1/userinfo
PAYLOAD_PUBLIC_ZITADEL_AUTHORIZE_ENDPOINT=http://localhost:8080/oauth/v2/authorize
PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID= #the one you get from Zitadel app
PAYLOAD_PUBLIC_ZITADEL_COOKIE_NAME= #(optional) if you want to specify a different cookie name
PAYLOAD_PUBLIC_ZITADEL_COOKIE_SECURE= #(optional) if you want to specify a secure cookie (default = false)
PAYLOAD_PUBLIC_ZITADEL_COOKIE_SAMESITE= #(optional) if you want to specify a different sameSite option for cookie. default = "lax"
PAYLOAD_PUBLIC_COOKIE_DOMAIN= #(optional) if you want to specify a cookie domain
PAYLOAD_PUBLIC_OIDC_SCOPE= #(optional) scopes requested at login, used when the plugin config sets no `scope`. Default: "openid email profile urn:zitadel:iam:user:metadata"
```

Server-side variables for roles (see "Users and roles"):

```sh
OIDC_ROLES_SOURCE= #(optional) "zitadel-metadata" (default) or "claim"
OIDC_ROLES_CLAIM= #(optional) claim path for the "claim" source, e.g. "realm_access.roles"
OIDC_ROLES_MAPPING= #(optional) JSON object mapping provider roles to roles, e.g. {"realm-admin":"admin"}
OIDC_MISSING_ROLES_POLICY= #(optional) "keep" (default) or "default"
```

Despite the `ZITADEL` in the variable names, the login flow is standard OIDC (authorization code with PKCE, then the userinfo endpoint), so other providers such as Keycloak work too: point the endpoints at the provider, set `PAYLOAD_PUBLIC_OIDC_SCOPE` (for example `openid email profile`), and use the `claim` roles source.

### payload.config.ts

```js
import { ZitadelStrategyPlugin } from "@newesissrl/payload-zitadel-plugin/dist/plugins";
import { LoginButton } from "@newesissrl/payload-zitadel-plugin/dist/components/LoginButton";

const buildConfigAsync = async () => {
    const zitadelPlugin = await ZitadelStrategyPlugin({
      ui: {
        beforeOrAfterLogin? // where to place the button (before|after, default = "after")
        loginButtonLabel? // the label to use for the login button (default = "login-with-zitadel")
        LoginButton: LoginButton // the component to use for the login button
      },
      auth: {
        authorizeEndpoint: process.env.PAYLOAD_PUBLIC_ZITADEL_AUTHORIZE_ENDPOINT,
        clientID: process.env.PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID,
        redirectUri: process.env.PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI,
      },
      fieldsMappings: [], // useful to remap fields from idP to the desired `required` fields
      /*
      [{
        from: "name",
        to: "first_name"
      },
      ...]
      */
     loggerOptions? // optional logging options for `pino` library
     missingRolesPolicy? // "keep" (default) or "default": see "Users and roles" below
     roles? // { source, claim, mapping }: overrides the OIDC_ROLES_* variables, see "Users and roles"
    });
    return buildConfig({
      .....
      plugins: [...., zitadelPlugin],
    })
}
```

## Users and roles

### Finding and creating users

On each request that carries the Zitadel cookie, the plugin reads the user from the `PAYLOAD_PUBLIC_ZITADEL_USER_INFO` endpoint and looks for a matching user in the auth collection:

1. By `sub` (the Zitadel user ID). The plugin adds a `sub` field to the auth collection. The field is indexed and can't be created or changed through the API; only the plugin writes it.
2. By `email`, only if the userinfo response has `email_verified: true`. Unverified emails are never used to link an existing account.

If no user matches, the plugin creates one. If more than one user has the same `sub`, or the userinfo response has no `sub`, the login is refused.

`sub` isn't a unique index, because existing documents may store `sub` as `null` or an empty string, which a unique index would reject. To enforce uniqueness at the database level, clean those values up first, then add a unique sparse index on `sub`.

### Where roles come from

`OIDC_ROLES_SOURCE` (or the `roles.source` plugin option) chooses the source:

| Source | Reads | Use for |
|---|---|---|
| `zitadel-metadata` (default) | The Zitadel user metadata key `roles` | Compatibility with earlier versions |
| `claim` | The claim at `OIDC_ROLES_CLAIM` in the userinfo response | Zitadel project roles, Keycloak, any OIDC provider |

Claim examples:

| Provider | `OIDC_ROLES_CLAIM` | Provider setting |
|---|---|---|
| Zitadel project roles | `urn:zitadel:iam:org:project:roles` | On the project, enable "Assert Roles on Authentication" so roles are in the userinfo response. |
| Keycloak realm roles | `realm_access.roles` | On the "realm roles" mapper of the `roles` client scope, enable "Add to userinfo". |
| Keycloak client roles | `resource_access.<client-id>.roles` | Same, on the "client roles" mapper. |
| Providers with groups | `groups` | Add a groups claim to the userinfo response. |

A claim value can be an array of strings, a comma-separated string, a JSON array in a string, or an object whose keys are the roles (Zitadel's project roles format). The path is first tried as a whole key, then split on dots.

`OIDC_ROLES_MAPPING` translates provider roles to roles of the auth collection, for example `{"realm-admin":"admin","content-team":["editor"]}`. Roles without a mapping pass through unchanged. Whatever the source, roles that aren't options of the `roles` field are then dropped with a warning, and `missingRolesPolicy` applies when none is left.

### Roles from Zitadel metadata

Request the `urn:zitadel:iam:user:metadata` scope (it's in the default scope) and set a user metadata key named `roles` in Zitadel. Its value can be:

- a comma-separated list: `admin,editor` (spaces and quotes around values are ignored);
- a JSON array: `["admin","editor"]`.

The plugin trims values, drops empty ones and duplicates, and writes the result to the user's `roles` field. Roles that aren't options of the auth collection's `roles` field are dropped with a warning; they don't make the login fail.

`missingRolesPolicy` decides what happens when the metadata has no `roles` key, or none of its roles is known:

- `"keep"` (default): the user's roles are left unchanged. New users get the field's default value.
- `"default"`: the user's roles are reset to the `roles` field's `defaultValue`. Use this when Zitadel is the only place roles are managed, so that removing the metadata key also removes the roles.

## Notes

If you want to override the `LoginButton` component, your React component must accept those properties:

```js
loginButtonLabel,
loginUrl // the server login route; link to it
```

Since 1.1.2 the button no longer builds the authorization request in the browser, so the `codeChallenge`, `authorizeEndpoint`, `clientID`, `scope`, `codeChallengeMethod` and `state` properties are no longer passed.
