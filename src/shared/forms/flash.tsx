// effects: pure
import { t } from "#i18n";
import {
  consumeFlash,
  getConflictPage,
  getFlash,
} from "#shared/flash-context.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import { appendIframeParam } from "#shared/request-context.ts";
import { ErrorAlert } from "#templates/components/error.tsx";

/** A stale row move needs the list address, but has no draft to review. */
const draftLink = () => {
  const page = getConflictPage();
  if (!page) return null;
  const draft = getSavedFormData();
  const marks = [
    "settingsOriginal",
    "settingsVersion",
    "reviewedItem",
    "mergeVersion",
  ];
  return draft && marks.some((key) => draft.has(key)) ? page : null;
};

export const Flash = ({ error, success, info }: FlashFields): JSX.Element => {
  if (error || success || info) consumeFlash();
  const current = error && draftLink();
  return (
    <>
      {success ? (
        <div class="success" role="alert">
          {success}
        </div>
      ) : null}
      {info ? (
        <div class="info" role="alert">
          {info}
        </div>
      ) : null}
      {error ? (
        <ErrorAlert>
          {error}
          {current ? (
            <>
              {" "}
              <a href={appendIframeParam(current)}>{t("common.open_latest")}</a>
            </>
          ) : null}
        </ErrorAlert>
      ) : null}
    </>
  );
};

/** The Flash notice for a page's own message bag: null when the bag holds no
 *  message, so the page shows no notice at all. */
export const flashNotice = ({
  error,
  info,
  success,
}: FlashFields): JSX.Element | null => {
  if (error === undefined && info === undefined && success === undefined) {
    return null;
  }
  return <Flash error={error} info={info} success={success} />;
};

export const requestFlash = (): JSX.Element | null => flashNotice(getFlash());
