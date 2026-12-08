import type { Config } from "mzinga/config";
import type { IncomingAuthType } from "mzinga/dist/auth";
import { ZitadelStrategy } from "../strategies";
import type {
  MissingRolesPolicy,
  ZitadelStrategyPluginConfig,
} from "../types";
import { loginUrlFor } from "../utils/loginUrl";
const generateComponentConfigForProviders = async (
  pluginConfig: ZitadelStrategyPluginConfig
) => {
  // The authorization request (PKCE, state, scope) is built by the server
  // login route, so the browser only needs its URL.
  return pluginConfig.ui.LoginButton({
    loginButtonLabel: pluginConfig.ui.loginButtonLabel,
    loginUrl: loginUrlFor(pluginConfig.auth.redirectUri),
  });
};
const DEFAULT_LOGIN_BUTTON_LABEL = "login-with-zitadel";
export const ZitadelStrategyPlugin = (
  pluginConfig?: ZitadelStrategyPluginConfig
) => {
  return async (incomingConfig: Config): Promise<Config> => {
    const collectionWithAuth = incomingConfig.collections?.find(
      (c) => c.slug === incomingConfig.admin.user
    );
    if (!collectionWithAuth) {
      return incomingConfig;
    }
    if (
      !(pluginConfig.ui && pluginConfig.auth && pluginConfig?.ui.LoginButton)
    ) {
      return incomingConfig;
    }
    pluginConfig = {
      ...pluginConfig,
      ui: {
        ...pluginConfig.ui,
        loginButtonLabel:
          pluginConfig.ui.loginButtonLabel || DEFAULT_LOGIN_BUTTON_LABEL,
      },
    };

    const componentPlacement = pluginConfig.ui.beforeOrAfterLogin || "after";
    const componentsType = `${componentPlacement}Login`;
    const baseLoginComponents =
      (incomingConfig.admin?.components || {})[componentsType] || [];
    const loginComponents = [].concat(
      baseLoginComponents,
      await generateComponentConfigForProviders(pluginConfig)
    );
    collectionWithAuth.fields.push({
      name: "sub",
      type: "text",
      // Logins look users up by `sub`, so it must never be writable through
      // the API. The strategy writes it with the Local API, which bypasses
      // field access.
      index: true,
      access: {
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        condition: (data) => {
          return data.sub;
        },
      },
    });
    collectionWithAuth.auth = {
      ...(typeof collectionWithAuth.auth === typeof true
        ? {}
        : (collectionWithAuth.auth as IncomingAuthType)),
      strategies: [
        {
          name: ZitadelStrategy.name,
          strategy: (ctx) => {
            return new ZitadelStrategy(
              ctx,
              ctx.config.admin.user,
              pluginConfig.fieldsMappings,
              pluginConfig.loggerOptions,
              {
                missingRolesPolicy:
                  pluginConfig.missingRolesPolicy ||
                  (process.env.OIDC_MISSING_ROLES_POLICY as MissingRolesPolicy),
                roles: pluginConfig.roles,
              }
            );
          },
        },
      ],
    };
    collectionWithAuth.hooks = {
      ...collectionWithAuth.hooks,
      afterLogout: (collectionWithAuth.hooks?.afterLogout || []).concat([
        async ({ collection, res }) => {
          const cookieOptions = {
            domain: undefined,
            httpOnly: true,
            path: "/",
            sameSite: collection.auth.cookies.sameSite,
            secure: collection.auth.cookies.secure,
          };

          if (collection.auth.cookies.domain) {
            cookieOptions.domain = collection.auth.cookies.domain;
          }
          const cookieName =
            process.env.PAYLOAD_PUBLIC_ZITADEL_COOKIE_NAME || "idp_token";
          res.clearCookie(cookieName, cookieOptions);
        },
      ]),
    };
    const config: Config = {
      ...incomingConfig,
      i18n: {
        resources: {
          ...incomingConfig.i18n?.resources,
          en: {
            zitadel: {
              [DEFAULT_LOGIN_BUTTON_LABEL]: "Login with Zitadel",
            },
            ...incomingConfig.i18n?.resources?.en,
          },
          it: {
            zitadel: {
              [DEFAULT_LOGIN_BUTTON_LABEL]: "Effettua l'accesso con Zitadel",
            },
            ...incomingConfig.i18n?.resources?.it,
          },
        },
      },
      admin: {
        ...incomingConfig.admin,
        components: {
          ...incomingConfig.admin.components,
          [componentsType]: loginComponents,
        },
      },
    };
    return config;
  };
};
