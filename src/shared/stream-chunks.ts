// effects: pure
/**
 * Read a byte stream one chunk at a time.
 *
 * Both the storage byte-collector and the line reader walk a
 * `ReadableStream<Uint8Array>` with the same getReader/read/done loop. This
 * holds that loop in one place and hands each chunk out as it arrives. The
 * reader lock is always released, even when the caller stops early or throws.
 */
import { concatBytes } from "#crypto/utils.ts";
import { collectItemsAsync, stateCell } from "#shared/fp-cells.ts";

export async function* streamChunks(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Collect all bytes from `stream`, cancelling and throwing `limit.onExceeded()`
 * if total bytes exceed `limit.maxBytes`. */
export const collectStreamBytes = async (
  stream: ReadableStream<Uint8Array>,
  limit?: { maxBytes: number; onExceeded: () => Error },
): Promise<Uint8Array<ArrayBuffer>> => {
  const { items: chunks, result: exceeded } = await collectItemsAsync<
    Uint8Array,
    Error | null
  >(async (emit) => {
    const size = stateCell(0);
    for await (const chunk of streamChunks(stream)) {
      if (limit && size.update((n) => n + chunk.length) > limit.maxBytes) {
        return limit.onExceeded();
      }
      emit(chunk);
    }
    return null;
  });
  if (exceeded) {
    await stream.cancel();
    throw exceeded;
  }
  return concatBytes(chunks);
};
