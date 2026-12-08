// effects: pure

import type { Child } from "#jsx/jsx-runtime.ts";

export type BadgeVariant =
  | "default"
  | "ok"
  | "missing"
  | "alert"
  | "danger"
  | "warning";

const BADGE_CLASS: Record<BadgeVariant, string> = {
  alert: "badge-alert",
  danger: "badge danger",
  default: "badge",
  missing: "badge-missing",
  ok: "badge-ok",
  warning: "badge-warning",
};

export const Badge = ({
  variant = "default",
  children,
}: {
  variant?: BadgeVariant;
  children: Child;
}): JSX.Element => <span class={BADGE_CLASS[variant]}>{children}</span>;

export const statusBadge = (
  on: boolean,
  onLabel: Child,
  offLabel: Child,
): JSX.Element => (
  <Badge variant={on ? "ok" : "missing"}>{on ? onLabel : offLabel}</Badge>
);
