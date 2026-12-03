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
```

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
codeChallenge,
authorizeEndpoint,
redirectUri,
clientID,
scope,
codeChallengeMethod,
state
```
