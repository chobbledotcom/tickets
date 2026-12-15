import { compact, mapSequential } from "#fp";
import { shortHash } from "#scripts/checksum.ts";
import { remembered } from "#shared/remembered.ts";
import {
  type RegistryScope,
  type ResolvedEntry,
  readEquivalentRegistry,
  registryEntryId,
  registryRewrites,
} from "./equivalent-registry.ts";
import { withCopyBackLock } from "./isolation-lock.ts";
import { writeCheckedFiles } from "./snapshot-copy-back.ts";

export interface ProofReview {
  excerpt: string;
  key: string;
  location: string;
  reason: string;
  stamp: string;
  token: string;
}

const sha256 = async (text: string): Promise<string> => {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest).toHex();
};

const excerptFor = ({ original, mutant }: ResolvedEntry): string => {
  const start = original.lastIndexOf("\n", mutant.start - 1) + 1;
  const end = original.indexOf("\n", mutant.end);
  return original.slice(start, end < 0 ? original.length : end).trim();
};

export const proofReviews = () => {
  const stampFor = remembered(
    (original: string) => `audited:${shortHash(original)}`,
  );
  const revisionFor = remembered(sha256);
  return async (entry: ResolvedEntry): Promise<ProofReview | null> => {
    const stamp = stampFor(entry.original);
    if (entry.stamp === stamp) return null;
    const { column, line } = entry.mutant;
    return {
      excerpt: excerptFor(entry),
      key: entry.key,
      location: `${entry.sourcePath}:${line}:${column}`,
      reason: entry.reason,
      stamp,
      token: await sha256(
        JSON.stringify([await revisionFor(entry.original), entry.chunk]),
      ),
    };
  };
};

const renewedChunk = (entry: ResolvedEntry, stamp: string): string => {
  const comment = entry.line.indexOf("#");
  const at = entry.line.lastIndexOf(
    entry.stamp,
    comment < 0 ? entry.line.length : comment,
  );
  return (
    entry.chunk.slice(0, at) +
    stamp +
    entry.chunk.slice(at + entry.stamp.length)
  );
};

/** Accept only the source revision and registry line that the reviewer saw. */
export const renewEquivalentMutants = async (
  scope: RegistryScope,
  tokens: readonly string[],
): Promise<number> =>
  await withCopyBackLock(scope.root, async () => {
    const { registries, resolved } = await readEquivalentRegistry(scope);
    const wanted = new Set(tokens);
    const reviewEntry = proofReviews();
    const matched = compact(
      await mapSequential(async (entry: ResolvedEntry) => {
        const review = await reviewEntry(entry);
        return review !== null && wanted.has(review.token)
          ? { entry, review }
          : null;
      })(resolved),
    );
    const matchedTokens = new Set(matched.map(({ review }) => review.token));
    const missing = [...wanted].filter((token) => !matchedTokens.has(token));
    if (missing.length > 0) {
      throw new Error(
        `Renewal tokens do not match the current source and registry: ${missing.join(", ")}. Run the audit again.`,
      );
    }
    const replacements = new Map(
      matched.map(({ entry, review }) => [
        registryEntryId(entry),
        renewedChunk(entry, review.stamp),
      ]),
    );
    const originals = new Map(
      matched.map(({ entry }) => [entry.file, entry.original]),
    );
    const changes = registryRewrites(registries, replacements);
    const verifySources = async () => {
      for (const [file, original] of originals) {
        if ((await Deno.readTextFile(file)) !== original) {
          throw new Error(
            `${file} changed during renewal. Run the audit again.`,
          );
        }
      }
    };
    await writeCheckedFiles(scope.root, changes, (entry) => entry.after, {
      verify: verifySources,
    });
    return replacements.size;
  });
