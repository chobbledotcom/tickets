// effects: pure
import {
  consumeFlash,
  flashConsumed,
  getFlash,
} from "#shared/flash/context.ts";
import {
  type FlashFields,
  flashMessage,
  hasFlashMessage,
} from "#shared/flash/fields.ts";
import { ErrorAlert } from "#templates/components/error.tsx";

const FLASH_TONES = ["success", "warning", "info"] as const;

export const Flash = (fields: FlashFields): JSX.Element => {
  if (hasFlashMessage(fields)) consumeFlash();
  return (
    <>
      {FLASH_TONES.map((tone) =>
        fields[tone] ? (
          <div class={tone} role="alert">
            {fields[tone]}
          </div>
        ) : null,
      )}
      {fields.error ? (
        <ErrorAlert>{flashMessage(fields.error)}</ErrorAlert>
      ) : null}
    </>
  );
};

/** The Flash notice for a page's own message bag: null when the bag holds no
 *  message, so the page shows no notice at all. */
export const flashNotice = (fields: FlashFields): JSX.Element | null =>
  hasFlashMessage(fields) ? <Flash {...fields} /> : null;

export const requestFlash = (): JSX.Element | null =>
  flashConsumed() ? null : flashNotice(getFlash());
