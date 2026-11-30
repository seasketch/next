import { MailIcon } from "@heroicons/react/outline";
import { useAuth0 } from "@auth0/auth0-react";
import { Trans, useTranslation } from "react-i18next";
import { signInReturnTo } from "../auth/ProjectAccessGate";
import {
  projectSupportMailto,
  SEASKETCH_SUPPORT_EMAIL,
} from "../components/contactEmail";

export default function BookmarkAccessActions({
  signedIn,
  supportEmail,
  projectName,
  projectSlug,
  reason,
  detail,
  compact = false,
}: {
  signedIn: boolean;
  supportEmail?: string | null;
  projectName?: string | null;
  projectSlug?: string | null;
  reason: string;
  detail?: string | null;
  compact?: boolean;
}) {
  const { t } = useTranslation("mapBookmarks");
  const auth0 = useAuth0();
  const address = supportEmail?.trim() || SEASKETCH_SUPPORT_EMAIL;
  const contactHref = projectSupportMailto({
    supportEmail,
    projectName,
    projectSlug,
    reason,
    detail,
    visitorEmail: auth0.user?.email,
    pageUrl: typeof window === "undefined" ? undefined : window.location.href,
  });

  const buttonPadding = compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-sm";

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {!signedIn && (
        <button
          type="button"
          className={`inline-flex items-center justify-center rounded-lg bg-primary-500 font-medium text-white shadow-sm hover:bg-primary-600 ${buttonPadding}`}
          onClick={() =>
            auth0.loginWithRedirect({
              appState: { returnTo: signInReturnTo(window.location) },
              authorizationParams: { prompt: "login" },
            })
          }
        >
          <Trans ns="mapBookmarks">Sign in</Trans>
        </button>
      )}
      <a
        href={contactHref}
        className={`inline-flex items-center gap-1.5 rounded-lg font-medium transition ${buttonPadding} ${
          signedIn
            ? "bg-primary-500 text-white shadow-sm hover:bg-primary-600"
            : "border border-slate-300 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
        }`}
      >
        <MailIcon className={compact ? "h-3.5 w-3.5 shrink-0" : "h-4 w-4 shrink-0"} />
        <span>{t("Contact {{email}}", { email: address })}</span>
      </a>
    </div>
  );
}
