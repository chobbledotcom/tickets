// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Share buttons on public-page rows. Hand the URL to the browser's share
 * sheet where one exists (mostly phones). Copy it to the clipboard otherwise.
 * Select the link's text when the browser offers neither. */
import { enhanceAll, requiredAttribute } from "#src/ui/client/dom.ts";
import { createTimerSlot } from "#src/ui/client/lifecycle.ts";

const COPIED_MS = 2000;

/** How the share sheet answered: it took the URL, the visitor stopped it, or
 * the browser never offered one. A stopped sheet ends the click: the visitor
 * said no, so no copy follows. */
type ShareAnswer = "shared" | "stopped" | "absent";

/** Run one share action when the browser offers the capability. A refusal or
 * a failed action reports as not done, so the click falls through to the next
 * way of sharing. */
const whenOffered = async (
  offered: boolean,
  action: () => Promise<void>,
): Promise<boolean> => {
  if (!offered) return false;
  try {
    await action();
    return true;
  } catch {
    return false;
  }
};

const copyUrl = (url: string): Promise<boolean> =>
  whenOffered(Boolean(navigator.clipboard), () =>
    navigator.clipboard.writeText(url),
  );

const shareUrl = async (url: string): Promise<ShareAnswer> => {
  if (!navigator.share) return "absent";
  try {
    await navigator.share({ url });
    return "shared";
  } catch (error) {
    // The Web Share spec rejects a cancelled sheet with an AbortError. The
    // visitor stopped the share, so the click ends without a copy.
    if (error instanceof DOMException && error.name === "AbortError") {
      return "stopped";
    }
    return "absent";
  }
};

/** Give the row's link text a selection, so a manual copy needs one
 * right-click. The link shows the full URL, so the copy carries one too.
 * Works where the share sheet and the clipboard both refuse. */
const selectLink = (button: HTMLButtonElement): void => {
  const link = button
    .closest(".public-url-row")
    ?.querySelector("[data-share-link]");
  if (!link) return;
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.selectAllChildren(link);
};

/** One Share click: the share sheet first, the clipboard second, the link
 * selection when the browser offers neither. A cancelled share sheet ends
 * the click. The clipboard takes over only on a failed share attempt. The
 * wiring only hands over buttons that carry a share URL. */
const shareOrCopy = async (
  button: HTMLButtonElement,
  flashCopied: () => void,
): Promise<void> => {
  const url = requiredAttribute(button, "data-share-url");
  if ((await shareUrl(url)) !== "absent") return;
  if (await copyUrl(url)) flashCopied();
  else selectLink(button);
};

const wireShareButton = (button: HTMLButtonElement): void => {
  const timer = createTimerSlot();
  const originalLabel = button.textContent;
  const copiedLabel = button.dataset.copiedLabel ?? "Copied";
  const flashCopied = (): void => {
    button.textContent = copiedLabel;
    timer.schedule(() => {
      button.textContent = originalLabel;
    }, COPIED_MS);
  };
  button.addEventListener("click", () => {
    void shareOrCopy(button, flashCopied);
  });
};

export const initShareButtons = enhanceAll<HTMLButtonElement>(
  "button[data-share-url]",
  wireShareButton,
);
