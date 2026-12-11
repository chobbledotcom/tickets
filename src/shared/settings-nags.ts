import { getSettingsNagItems } from "#shared/settings/nags.ts";
import { getSuperuserState } from "#shared/superuser.ts";
import type { LabeledLink } from "#types";

export const getSettingsNagItemsForOwner = async (): Promise<LabeledLink[]> => {
  const items = getSettingsNagItems();
  const superuser = await getSuperuserState();
  return superuser.available && superuser.choice === "" && !superuser.activated
    ? [
        ...items,
        {
          href: "/admin/settings/account#settings-superuser",
          label: "Choose whether to enable a superuser recovery account.",
        },
      ]
    : items;
};
