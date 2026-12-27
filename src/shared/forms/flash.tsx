// effects: pure
import { consumeFlash, getFlash } from "#shared/flash-context.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { ErrorAlert } from "#templates/components/error.tsx";

const FLASH_TONES = ["success", "warning", "info"] as const;

export const Flash = (fields: FlashFields): JSX.Element => {
  if (fields.error || FLASH_TONES.some((tone) => fields[tone])) {
    consumeFlash();
  }
  return (
    <>
      {FLASH_TONES.map((tone) =>
        fields[tone] ? (
          <div class={tone} role="alert">
            {fields[tone]}
          </div>
        ) : null,
      )}
      {fields.error ? <ErrorAlert>{fields.error}</ErrorAlert> : null}
    </>
  );
};

/** The Flash notice for a page's own message bag: null when the bag holds no
 *  message, so the page shows no notice at all. */
export const flashNotice = (fields: FlashFields): JSX.Element | null => {
  if (
    fields.error === undefined &&
    FLASH_TONES.every((tone) => fields[tone] === undefined)
  ) {
    return null;
  }
  return <Flash {...fields} />;
};

export const requestFlash = (): JSX.Element | null => flashNotice(getFlash());
