import { basename, relative, resolve } from "node:path";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { readTlaSource } from "#scripts/tla/source.ts";
import {
  hasValidWitnesses,
  isReviewSourcePath,
  type ModelControl,
  TRANSLATOR,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";

const issue = (
  rule: string,
  problem: string,
  fix: string,
  line = 1,
): PerFileFinding => ({ fix, line, problem, rule });

const contextIssues = (declaration: VerificationModule): PerFileFinding[] =>
  declaration.context.flatMap((path, index) => [
    ...(isReviewSourcePath(path)
      ? []
      : [
          issue(
            "review-context",
            `${declaration.module} has a forbidden context path: ${path}.`,
            "Declare a canonical repository source path.",
          ),
        ]),
    ...(declaration.context.indexOf(path) < index
      ? [
          issue(
            "duplicate-context",
            `${declaration.module} repeats context path ${path}.`,
            "Declare each context path once.",
          ),
        ]
      : []),
  ]);

const witnessIssues = (
  module: string,
  control: ModelControl,
): PerFileFinding[] => {
  const { phase, name } = control;
  if (phase !== "initial" && phase !== "step") {
    return [
      issue(
        "control-phase",
        `${module} has an invalid control phase.`,
        "Use initial or step.",
      ),
    ];
  }
  if (hasValidWitnesses(control)) return [];
  return [
    issue(
      "control-witness",
      `${module} has an invalid ${phase} witness for ${name}.`,
      "Give at least one witness. Name a field in each state of the required phase.",
    ),
  ];
};

const controlIssues = (declaration: VerificationModule): PerFileFinding[] => {
  if (declaration.kind === "helper") return [];
  const names = declaration.controls.map((control) => control.name);
  return [
    ...(declaration.controls.length === 0
      ? [
          issue(
            "missing-control",
            `${declaration.module} has no negative control.`,
            "Declare a corruption that produces a real counterexample.",
          ),
        ]
      : []),
    ...declaration.controls.flatMap((control, index) => [
      ...(control.name.trim() === "" || names.indexOf(control.name) < index
        ? [
            issue(
              "control-name",
              `${declaration.module} has an empty or repeated control name.`,
              "Give each control a distinct failure name.",
            ),
          ]
        : []),
      ...witnessIssues(declaration.module, control),
    ]),
  ];
};

const declarationIssues = (
  declaration: VerificationModule,
): PerFileFinding[] => [
  ...contextIssues(declaration),
  ...controlIssues(declaration),
  ...(declaration.module === TRANSLATOR
    ? [
        issue(
          "reserved-module",
          `${TRANSLATOR} is reserved for the translator checks.`,
          "Choose a different module name.",
        ),
      ]
    : []),
  ...(/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(declaration.module)
    ? []
    : [
        issue(
          "module-name",
          `Invalid module name: ${declaration.module}.`,
          "Use a TLA module identifier.",
        ),
      ]),
];

/** Check declared inputs before a checker or a review can trust the inventory. */
export const findRegistryIssues = (
  declarations: readonly VerificationModule[],
  files: readonly string[],
): PerFileFinding[] => {
  const names = declarations.map((declaration) => declaration.module);
  const declared = new Set(names);
  const selected = new Set(
    files.map((file) => relative(Deno.cwd(), resolve(file))),
  );
  return [
    ...declarations.flatMap((declaration, index) => {
      const name = declaration.module;
      return [
        ...declarationIssues(declaration),
        ...(names.indexOf(name) < index
          ? [
              issue(
                "duplicate-module",
                `Module ${name} is declared twice.`,
                "Keep one declaration per module.",
              ),
            ]
          : []),
        ...(selected.has(`verification/${name}.tla`)
          ? []
          : [
              issue(
                "missing-module",
                `Module ${name} has no source file.`,
                "Add its maintained source or remove the declaration.",
              ),
            ]),
      ];
    }),
    ...[...selected].flatMap((file) => {
      const name = basename(file, ".tla");
      return !declared.has(name) || file !== `verification/${name}.tla`
        ? [
            issue(
              "unregistered-module",
              `${file} has no declaration.`,
              "Declare the maintained module as a model or helper.",
            ),
          ]
        : [];
    }),
  ];
};

/** Judge identity and helper escapes, not mathematical strength. */
export const findModuleIssues = (
  file: string,
  content: string,
  declaration: VerificationModule,
): PerFileFinding[] => {
  const source = readTlaSource(file, content);
  const statefulHelper =
    declaration.kind === "helper"
      ? source.tokens.find(
          (token) =>
            token.kind === "identifier" &&
            (token.text === "VARIABLE" || token.text === "VARIABLES"),
        )
      : undefined;
  return [
    ...declarationIssues(declaration),
    ...(source.moduleName !== declaration.module ||
    basename(file, ".tla") !== source.moduleName
      ? [
          issue(
            "module-identity",
            `The header does not name ${declaration.module}.`,
            "Match the source file and declared module names.",
            source.moduleLine,
          ),
        ]
      : []),
    ...(statefulHelper === undefined
      ? []
      : [
          issue(
            "stateful-helper",
            "A helper declares state variables.",
            "Register this module as a model with checks and controls.",
            statefulHelper.start.line,
          ),
        ]),
    ...source.comments
      .filter((comment) => /jscpd\s*:\s*ignore/i.test(comment.text))
      .map((comment) =>
        issue(
          "clone-ignore",
          "A TLA comment requests a clone exclusion.",
          "Extract a shared rule instead of an exclusion.",
          comment.line,
        ),
      ),
  ];
};
