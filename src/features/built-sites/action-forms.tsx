// effects: pure
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import {
  Icon,
  type IconName,
  SubmitButton,
} from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";

export const SiteActionForm = ({
  siteId,
  action,
  children,
}: {
  siteId: number;
  action: string;
  children: Child;
}): JSX.Element => (
  <AdminPostForm
    action={`/admin/built-sites/${siteId}/${action}`}
    hideWhenBlocked
    layout="inline"
  >
    {children}
  </AdminPostForm>
);

export const TranslatedSubmitButton = ({
  icon,
  labelKey,
}: {
  icon: IconName;
  labelKey: string;
}): JSX.Element => <SubmitButton icon={icon}>{t(labelKey)}</SubmitButton>;

export const ConfirmActionButton = ({
  action,
  confirmKey,
  icon,
  labelKey,
  siteId,
}: {
  action: string;
  confirmKey: string;
  icon: IconName;
  labelKey: string;
  siteId: number;
}): JSX.Element => (
  <SiteActionForm action={action} siteId={siteId}>
    <button onclick={`return confirm('${t(confirmKey)}')`} type="submit">
      <Icon name={icon} />
      <span>{t(labelKey)}</span>
    </button>
  </SiteActionForm>
);
