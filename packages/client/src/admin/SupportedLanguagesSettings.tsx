import { useTranslation, Trans } from "react-i18next";
import {
  useProjectMetadataQuery,
  useToggleLanguageSupportMutation,
} from "../generated/graphql";
import languages from "../lang/supported";
import { MutationIndicatorState } from "../components/MutationStateCheckmarkIndicator";
import SupportedLanguagesCombobox from "./SupportedLanguagesCombobox";

export default function SupportedLanguagesSettings({ slug }: { slug: string }) {
  const { t } = useTranslation("admin");
  const { data } = useProjectMetadataQuery({
    variables: {
      slug,
    },
  });
  const [mutate, mutationState] = useToggleLanguageSupportMutation({
    optimisticResponse: (vars) => ({
      __typename: "Mutation",
      toggleLanguageSupport: {
        __typename: "ToggleLanguageSupportPayload",
        project: {
          __typename: "Project",
          id: data!.project!.id,
          supportedLanguages: [
            ...(data!.project!.supportedLanguages || []).filter(
              (l) => l !== vars.code
            ),
            ...(vars.enable ? [vars.code] : []),
          ],
        },
      },
    }),
  });

  const enabledCodes = (data?.project?.supportedLanguages || []).filter(
    (code): code is string => typeof code === "string"
  );

  const saveState: MutationIndicatorState = mutationState.loading
    ? "SAVING"
    : mutationState.called && !mutationState.error
    ? "SAVED"
    : "NONE";

  const handleToggle = (code: string, enable: boolean) => {
    if (!data?.project) {
      return;
    }
    mutate({
      variables: {
        slug,
        code,
        enable,
      },
    });
  };

  return (
    <div className="mt-5 relative">
      <div className="shadow sm:rounded-md sm:overflow-hidden">
        <div className="px-4 py-5 bg-white sm:p-6">
          <h3 className="text-lg font-medium leading-6 text-gray-900">
            {t("Supported Languages")}
          </h3>
          <p className="mt-1 text-sm leading-5 text-gray-500">
            <Trans ns="admin">
              SeaSketch will detect a user's language from browser and system
              settings and show content in that language if supported. Users
              can also select from supported languages in the sidebar. At this
              time the administrative interface is only available in English.
            </Trans>
          </p>
          <SupportedLanguagesCombobox
            languages={languages}
            enabledCodes={enabledCodes}
            disabled={!data?.project}
            saveState={saveState}
            error={mutationState.error?.message}
            onAdd={(code) => handleToggle(code, true)}
            onRemove={(code) => handleToggle(code, false)}
          />
        </div>
      </div>
    </div>
  );
}
