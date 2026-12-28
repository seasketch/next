import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { LockClosedIcon } from "@radix-ui/react-icons";
import { Trans } from "react-i18next";
import HighlightedText from "./HighlightedText";
import {
  authProviderLabel,
  isOauthAuthProvider,
  isPasswordAuthProvider,
} from "./accountIdentity";
import Fuse from "fuse.js";

export default function AccountIdentity({
  displayName,
  canonicalEmail,
  authProvider,
  nameIsDuplicated,
  match,
}: {
  displayName: string;
  canonicalEmail: string;
  authProvider?: string | null;
  nameIsDuplicated: boolean;
  match?: Fuse.FuseResultMatch;
}) {
  const [open, setOpen] = useState(false);
  const oauth = isOauthAuthProvider(authProvider);
  const password = isPasswordAuthProvider(authProvider);
  const showPill = oauth || (password && nameIsDuplicated);
  const providerName = authProviderLabel(authProvider);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <span
          className="inline-flex h-6 items-center min-w-0 max-w-full gap-1.5"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
        >
          <span className="truncate text-sm leading-6 xl:text-base">
            <HighlightedText text={displayName} match={match} />
          </span>
          {showPill && (
            <span className="inline-flex h-5 flex-none items-center gap-1 rounded-full border border-gray-200 bg-gray-50 px-1.5 text-[11px] font-medium leading-none text-gray-600">
              <LockClosedIcon
                className="block h-3 w-3 shrink-0 text-gray-500"
                aria-hidden
              />
              <span className="leading-none">
                {oauth ? (
                  // Provider labels such as google are not translated.
                  // eslint-disable-next-line i18next/no-literal-string
                  providerName
                ) : (
                  <Trans ns="admin">email</Trans>
                )}
              </span>
            </span>
          )}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="center"
          sideOffset={8}
          collisionPadding={8}
          className="z-50 w-max max-w-sm rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs text-gray-700 shadow-lg pointer-events-none"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          {oauth ? (
            <p className="whitespace-nowrap">
              <Trans ns="admin" values={{ provider: providerName }}>
                Signs in with {"{{provider}}"}.
              </Trans>
            </p>
          ) : (
            <p className="whitespace-nowrap">
              <Trans ns="admin">Signs in with email and password.</Trans>
            </p>
          )}
          <p className="mt-0.5 font-medium text-gray-900 whitespace-nowrap">
            {canonicalEmail}
          </p>
          <Popover.Arrow className="fill-white" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
