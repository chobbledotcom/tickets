// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Public contact form: solve the Botpoison proof-of-work challenge on submit
 * and inject the resulting solution as a hidden field before the form posts.
 *
 * Bundled to /contact.js so it runs under the site's strict CSP
 * (script-src 'self'). The widget's only network call is to
 * api.botpoison.com, allowed via connect-src.
 */

import BotpoisonDefault from "@botpoison/browser";
import { recordCell } from "#shared/fp-cells.ts";
import { createHiddenInput, setValue } from "#src/ui/client/dom.ts";

const FIELD = "_botpoison";

/** Minimal shape of the Botpoison browser client we use. */
type BotpoisonClient = { challenge: () => Promise<{ solution: string }> };
type BotpoisonConstructor = new (opts: {
  publicKey: string;
}) => BotpoisonClient;

// The package ships a CJS/UMD build whose typings declare an ESM default
// export, which Deno resolves to a namespace. At bundle time, esbuild binds
// the default import to the class, so cast to the constructor.
const Botpoison: BotpoisonConstructor =
  typeof BotpoisonDefault === "function"
    ? BotpoisonDefault
    : BotpoisonDefault.default;

export const initContactForm = (): void => {
  const form = document.querySelector<HTMLFormElement>(
    "form[data-botpoison-public-key]",
  );
  if (!form) return;

  const publicKey = form.dataset.botpoisonPublicKey;
  if (!publicKey) return;

  const botpoison = new Botpoison({ publicKey });
  const state = recordCell({ solved: false, solving: false });

  const solveAndSubmit = async (): Promise<void> => {
    try {
      const { solution } = await botpoison.challenge();
      const input = form.querySelector<HTMLInputElement>(
        `input[name="${FIELD}"]`,
      );
      if (input) {
        setValue(input, solution);
      } else {
        form.appendChild(createHiddenInput(FIELD, solution));
      }
    } catch {
      // Leave the solution unset. The server rejects unverified submissions.
    } finally {
      state.patch({ solved: true });
      form.requestSubmit();
    }
  };

  form.addEventListener("submit", (event) => {
    if (state.get().solved) return; // already solved — let the real submit proceed
    event.preventDefault();
    if (state.get().solving) return; // a solve is already in flight
    state.patch({ solving: true });
    void solveAndSubmit();
  });
};

initContactForm();
