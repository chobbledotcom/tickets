// effects: pure
import { PRIVATE_NO_STORE } from "#shared/cache-headers.ts";

export const methodNotAllowed = (methods: readonly string[]): Response =>
  new Response(null, {
    headers: { allow: methods.join(", "), "cache-control": PRIVATE_NO_STORE },
    status: 405,
  });
