/**
 * Inline `@unread-fields` JSDoc exemption tags on exported shapes and their
 * fields.
 *
 * Syntax: `@unread-fields <kind>: <evidence>`
 * where `<kind>` is one of {@link EXEMPTION_KINDS} and `<evidence>` names the
 * production consumer the type checker cannot see.
 */

import ts from "typescript";
import type { Step } from "#scripts/unread-fields/fields/steps.ts";
import { ownerKey } from "#scripts/unread-fields/identity.ts";
import {
  EXEMPTION_KINDS,
  type ExemptionReason,
  type ExemptionRule,
  reasonFor,
} from "#scripts/unread-fields/policy.ts";

const UNREAD_FIELDS_TAG = "unread-fields";

export interface InvalidRuleProblem {
  readonly file: string;
  readonly kind: "invalid rule";
  readonly line: number;
  readonly message: string;
}

export interface TaggedTarget {
  readonly exportedFrom: string;
  readonly node: ts.Node;
  readonly path: readonly Step[];
}

export interface TagScanResult {
  readonly invalidRules: readonly InvalidRuleProblem[];
  readonly rules: readonly ExemptionRule[];
}

const normalizeComment = (comment: ts.JSDocTag["comment"]): string =>
  (ts.getTextOfJSDocComment(comment) ?? "").replace(/\s+/g, " ").trim();

const parseReason = (
  tag: ts.JSDocTag,
): { ok: true; reason: ExemptionReason } | { ok: false; message: string } => {
  const text = normalizeComment(tag.comment);
  const colon = text.indexOf(":");
  if (colon === -1) {
    return {
      message: `Use "@${UNREAD_FIELDS_TAG} <kind>: <evidence>"`,
      ok: false,
    };
  }
  const rawKind = text.slice(0, colon).trim();
  const evidence = text.slice(colon + 1).trim();
  const kind = EXEMPTION_KINDS.find((candidate) => candidate === rawKind);
  if (kind === undefined) {
    return {
      message: `Unknown kind "${rawKind}". Expected one of: ${EXEMPTION_KINDS.join(", ")}`,
      ok: false,
    };
  }
  if (evidence === "") {
    return {
      message: "Tag must name the production evidence that the scan misses",
      ok: false,
    };
  }
  return { ok: true, reason: reasonFor(kind)(evidence) };
};

const unreadTagsOn = (node: ts.Node): readonly ts.JSDocTag[] =>
  ts.getJSDocTags(node).filter((tag) => tag.tagName.text === UNREAD_FIELDS_TAG);

const allUnreadTagsIn = (
  node: ts.Node,
  source: ts.SourceFile,
): readonly ts.JSDocTag[] => {
  if (ts.isJSDoc(node)) {
    return (node.tags ?? []).filter(
      (tag) => tag.tagName.text === UNREAD_FIELDS_TAG,
    );
  }
  return node
    .getChildren(source)
    .flatMap((child) => allUnreadTagsIn(child, source));
};

const invalidAt = (
  root: string,
  tag: ts.JSDocTag,
  message: string,
): InvalidRuleProblem => {
  const source = tag.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(tag.getStart(source));
  return {
    file: source.fileName.replace(`${root}/`, ""),
    kind: "invalid rule",
    line: line + 1,
    message,
  };
};

interface ClaimedTag {
  readonly exportedFrom: string;
  readonly path: readonly Step[];
  readonly tag: ts.JSDocTag;
}

const dedupeClaims = (claims: readonly ClaimedTag[]): readonly ClaimedTag[] => {
  const byKey = new Map(
    claims.map((claim) => [
      `${ownerKey(claim.exportedFrom, claim.path)}::${claim.tag.pos}`,
      claim,
    ]),
  );
  return [...byKey.values()];
};

const dedupeInvalid = (
  problems: readonly InvalidRuleProblem[],
): readonly InvalidRuleProblem[] => {
  const byKey = new Map(
    problems.map((problem) => [
      `${problem.file}:${problem.line}:${problem.message}`,
      problem,
    ]),
  );
  return [...byKey.values()];
};

/** Extract inline `@unread-fields` rules from exported shapes and fields, and
 * report any malformed or misplaced tags found in `sources`. */
export const collectInlineRules = (
  root: string,
  sources: readonly ts.SourceFile[],
  targets: readonly TaggedTarget[],
): TagScanResult => {
  const claims = dedupeClaims(
    targets.flatMap((target) =>
      unreadTagsOn(target.node).map((tag) => ({
        exportedFrom: target.exportedFrom,
        path: target.path,
        tag,
      })),
    ),
  );
  const claimedSet = new Set(claims.map(({ tag }) => tag));
  const parsed = claims.map((claim) => ({
    claim,
    result: parseReason(claim.tag),
  }));
  const rules: ExemptionRule[] = parsed.flatMap(({ claim, result }) =>
    result.ok
      ? [
          {
            exportedFrom: claim.exportedFrom,
            path: claim.path,
            reason: result.reason,
          },
        ]
      : [],
  );
  const malformed = parsed.flatMap(({ claim, result }) =>
    result.ok ? [] : [invalidAt(root, claim.tag, result.message)],
  );
  const misplaced = sources
    .flatMap((source) => allUnreadTagsIn(source, source))
    .filter((tag) => !claimedSet.has(tag))
    .map((tag) =>
      invalidAt(
        root,
        tag,
        `@${UNREAD_FIELDS_TAG} must sit on an exported shape or one of its fields`,
      ),
    );
  return {
    invalidRules: dedupeInvalid([...malformed, ...misplaced]),
    rules,
  };
};
