import React from "react";
import type { LoginButtonProps } from "./types";
import { useTranslation } from "react-i18next";

/**
 * Links to the server login route, which starts the authorization-code flow
 * with PKCE and a state bound to this browser (see routes.ts).
 */
const LoginButton = (props?: LoginButtonProps) => {
  return () => {
    const { t } = useTranslation("zitadel");
    const { loginButtonLabel, loginUrl } = props || {};
    if (!loginUrl) {
      return null;
    }
    return (
      <a
        className="btn btn--style-secondary btn--icon-style-without-border btn--size-medium"
        style={{
          width: "100%",
          display: "block",
        }}
        href={loginUrl}
      >
        {t(loginButtonLabel)}
      </a>
    );
  };
};
export default LoginButton;
