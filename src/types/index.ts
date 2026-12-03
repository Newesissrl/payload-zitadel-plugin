import type { RolesSourceConfig } from "../utils/roles";
export declare type ZitadelStrategyPluginConfig = {
  ui: UIPluginConfig;
  auth: AuthPluginConfig;
  fieldsMappings: FieldMapping[];
  loggerOptions?: any;
  /**
   * What to do when the Zitadel `roles` metadata is missing or contains no
   * known role: "keep" leaves the user's roles unchanged (default), "default"
   * resets them to the `roles` field's defaultValue.
   */
  missingRolesPolicy?: MissingRolesPolicy;
  /**
   * Where roles come from. Falls back to OIDC_ROLES_SOURCE, OIDC_ROLES_CLAIM
   * and OIDC_ROLES_MAPPING; the default is the Zitadel `roles` metadata.
   */
  roles?: Partial<RolesSourceConfig>;
};

export type MissingRolesPolicy = "keep" | "default";

export type AuthPluginConfig = {
  authorizeEndpoint: string;
  redirectUri: string;
  clientID: string;
  scope?: string;
  organizationId?: string;
};

export type UIPluginConfig = {
  loginButtonLabel?: string;
  beforeOrAfterLogin?: beforeOrAfterLoginType;
  LoginButton: any;
};
export declare type beforeOrAfterLoginType = "before" | "after";

export declare type ZitadelProviderConfig = {
  loginButtonLabel?: string;
  clientID?: string;
  clientSecret?: string;
  scope?: string;
};

export declare type PKCE = {
  code_verifier: string;
  code_challenge: string;
};

export declare type FieldMapping = {
  from: string;
  to: string;
  decode?: boolean;
};
