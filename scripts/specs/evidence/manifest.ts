import {
  AttachmentContentEncoding,
  type Envelope,
  type GherkinDocument,
  type Pickle,
} from "@cucumber/messages";
import { join } from "@std/path";
import sharp from "sharp";
import * as v from "valibot";
import { mapNotNullish } from "#fp";
import { removeIfPresent } from "#scripts/cleanup.ts";
import { SCREENSHOT_PROFILES } from "#scripts/screenshots/profile.ts";
import { firstDuplicateBy } from "#scripts/specs/metadata.ts";
import type { SpecCatalog } from "#scripts/specs/types.ts";
import { requireValue } from "#shared/required-value.ts";
import { sha256Hex } from "#shared/sha256.ts";
import { resolveEvidenceScenario } from "./resolve.ts";
import {
  EVIDENCE_REPOSITORY,
  type EvidenceCaptureDeclaration,
  type EvidenceManifest,
  EvidenceManifestSchema,
} from "./schema.ts";

export interface EvidenceBundle {
  assets: Map<string, Uint8Array>;
  manifest: EvidenceManifest;
}

export interface EvidenceBundleInput {
  catalog: SpecCatalog;
  commit: string;
  declarations: readonly EvidenceCaptureDeclaration[];
  messages: readonly Envelope[];
}

interface IndexedMessages {
  documents: Map<string, GherkinDocument>;
  pickleIdByStartedCase: Map<string, string>;
  pickles: Map<string, Pickle>;
}

interface CollectedAttachment {
  bytes: Uint8Array;
  scenario: ReturnType<typeof resolveEvidenceScenario>;
}

const filenameFor = (
  declaration: EvidenceCaptureDeclaration,
  profile: string,
): string => `${declaration.id}--${profile}.png`;

const attachmentKey = (caseId: string, filename: string): string =>
  `${caseId}\0${filename}`;

const indexMessages = (messages: readonly Envelope[]): IndexedMessages => {
  const mapMessages = <Value>(
    pick: (message: Envelope) => readonly [string, Value] | undefined,
  ): Map<string, Value> => new Map(mapNotNullish(pick)(messages));
  const documents = mapMessages((message) =>
    message.gherkinDocument?.uri
      ? [message.gherkinDocument.uri, message.gherkinDocument]
      : undefined,
  );
  const pickles = mapMessages((message) =>
    message.pickle ? [message.pickle.id, message.pickle] : undefined,
  );
  const pickleIdByTestCase = mapMessages((message) =>
    message.testCase
      ? [message.testCase.id, message.testCase.pickleId]
      : undefined,
  );
  const pickleIdByStartedCase = mapMessages((message) => {
    const started = message.testCaseStarted;
    if (!started) return;
    const pickleId = pickleIdByTestCase.get(started.testCaseId);
    if (!pickleId) {
      throw new Error(`No Pickle for Cucumber test case ${started.testCaseId}`);
    }
    return [started.id, pickleId];
  });
  return { documents, pickleIdByStartedCase, pickles };
};

const attachmentBytes = (
  attachment: NonNullable<Envelope["attachment"]>,
): Uint8Array => {
  if (attachment.contentEncoding !== AttachmentContentEncoding.BASE64) {
    throw new Error("Evidence PNG attachment is not base64 encoded");
  }
  return Uint8Array.fromBase64(attachment.body);
};

const scenarioForAttachment = (
  attachment: NonNullable<Envelope["attachment"]>,
  filename: string,
  catalog: SpecCatalog,
  index: IndexedMessages,
): ReturnType<typeof resolveEvidenceScenario> => {
  const startedId = attachment.testCaseStartedId;
  if (!startedId) throw new Error("Evidence attachment has no running case");
  const pickleId = index.pickleIdByStartedCase.get(startedId);
  const pickle = pickleId ? index.pickles.get(pickleId) : undefined;
  if (!pickle) {
    throw new Error(`No Cucumber scenario for attachment ${filename}`);
  }
  const document = index.documents.get(pickle.uri);
  if (!document) throw new Error(`No Gherkin document for ${pickle.uri}`);
  return resolveEvidenceScenario(catalog, document, pickle);
};

const parseAttachment = (
  message: Envelope,
  catalog: SpecCatalog,
  index: IndexedMessages,
  expected: ReadonlySet<string>,
): {
  attachment: NonNullable<Envelope["attachment"]>;
  filename: string;
  key: string;
  scenario: ReturnType<typeof resolveEvidenceScenario>;
} | null => {
  const attachment = message.attachment;
  if (!attachment) return null;
  const filename = attachment.fileName;
  if (!filename || attachment.mediaType !== "image/png") {
    throw new Error(
      `Unexpected evidence attachment ${filename ?? "without filename"}`,
    );
  }
  const scenario = scenarioForAttachment(attachment, filename, catalog, index);
  const key = attachmentKey(scenario.case.id, filename);
  if (!expected.has(key)) {
    throw new Error(`Unexpected evidence attachment ${filename}`);
  }
  return { attachment, filename, key, scenario };
};

const collectAttachments = (
  input: EvidenceBundleInput,
): Map<string, CollectedAttachment> => {
  const expected = new Set(
    input.declarations.flatMap((declaration) =>
      declaration.profiles.map((profile) =>
        attachmentKey(declaration.caseId, filenameFor(declaration, profile)),
      ),
    ),
  );
  const index = indexMessages(input.messages);
  const parsed = mapNotNullish((message: Envelope) =>
    parseAttachment(message, input.catalog, index, expected),
  )(input.messages);
  const duplicate = firstDuplicateBy(
    (entry: (typeof parsed)[number]) => entry.key,
  )(parsed);
  if (duplicate) {
    throw new Error(`Duplicate evidence attachment ${duplicate.filename}`);
  }
  const collected = new Map(
    parsed.map(
      (entry) =>
        [
          entry.key,
          {
            bytes: attachmentBytes(entry.attachment),
            scenario: entry.scenario,
          },
        ] as const,
    ),
  );
  for (const key of expected) {
    if (collected.has(key)) continue;
    throw new Error(
      `Missing evidence attachment ${key.slice(key.indexOf("\0") + 1)}`,
    );
  }
  return collected;
};

const imageSize = async (
  bytes: Uint8Array,
): Promise<{ height: number; width: number }> => {
  const metadata = await sharp(bytes).metadata();
  if (metadata.format !== "png" || !metadata.width || !metadata.height) {
    throw new Error("Evidence attachment is not a sized PNG");
  }
  return { height: metadata.height, width: metadata.width };
};

export const buildEvidenceBundle = async (
  input: EvidenceBundleInput,
): Promise<EvidenceBundle> => {
  const attachments = collectAttachments(input);
  const results = await Promise.all(
    input.declarations
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map(async (declaration) => {
        const firstProfile = requireValue(
          declaration.profiles[0],
          `No evidence profile for ${declaration.id}`,
        );
        const scenario = requireValue(
          attachments.get(
            attachmentKey(
              declaration.caseId,
              filenameFor(declaration, firstProfile),
            ),
          ),
          `No evidence scenario for ${declaration.id}`,
        ).scenario;
        const profileAssets = await Promise.all(
          declaration.profiles.toSorted().map(async (profileName) => {
            const filename = filenameFor(declaration, profileName);
            const attachment = requireValue(
              attachments.get(attachmentKey(declaration.caseId, filename)),
              `Missing evidence attachment ${filename}`,
            );
            const path = `assets/${filename}`;
            const profile = SCREENSHOT_PROFILES[profileName];
            return {
              asset: {
                ...(await imageSize(attachment.bytes)),
                mediaType: "image/png" as const,
                path,
                profile: profileName,
                sha256: await sha256Hex(attachment.bytes),
                viewport: {
                  deviceScaleFactor: profile.deviceScaleFactor,
                  height: profile.viewport.height,
                  width: profile.viewport.width,
                },
              },
              entry: [path, attachment.bytes] as const,
            };
          }),
        );
        return {
          assetEntries: profileAssets.map(({ entry }) => entry),
          capture: {
            assets: profileAssets.map(({ asset }) => asset),
            case: scenario.case,
            id: declaration.id,
            presentation: declaration.presentation,
            rule: scenario.rule,
            steps: scenario.steps,
            story: scenario.story,
          },
        };
      }),
  );
  const assets = new Map(results.flatMap(({ assetEntries }) => assetEntries));
  const captures = results.map(({ capture }) => capture);
  const manifest = v.parse(EvidenceManifestSchema, {
    app: { commit: input.commit, repository: EVIDENCE_REPOSITORY },
    captures,
    schemaVersion: 2,
  });
  return { assets, manifest };
};

const evidenceManifestJson = (manifest: EvidenceManifest): string =>
  `${JSON.stringify(manifest, null, 2)}\n`;

export const clearEvidenceOutput = async (outputDir: string): Promise<void> => {
  await removeIfPresent(outputDir, (path) =>
    Deno.remove(path, { recursive: true }),
  );
};

export const writeEvidenceBundle = async (
  outputDir: string,
  bundle: EvidenceBundle,
): Promise<void> => {
  await clearEvidenceOutput(outputDir);
  const assetsDir = join(outputDir, "assets");
  await Deno.mkdir(assetsDir, { recursive: true });
  await Promise.all(
    [...bundle.assets].map(([path, bytes]) =>
      Deno.writeFile(join(outputDir, path), bytes),
    ),
  );
  await Deno.writeTextFile(
    join(outputDir, "manifest.json"),
    evidenceManifestJson(bundle.manifest),
  );
};
