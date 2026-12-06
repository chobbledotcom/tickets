import { getSettingsNagItems } from "#shared/settings/nags.ts";
import { getSuperuserState } from "#shared/superuser.ts";
import type { NagItem } from "#types";

export const getSettingsNagItemsForOwner = async (): Promise<NagItem[]> => {
  const items = getSettingsNagItems();
  const superuser = await getSuperuserState();
  return superuser.available && superuser.choice === "" && !superuser.activated
    ? [
        ...items,
        {
          href: "/admin/settings#settings-superuser",
          id: "superuser",
          label: "Choose whether to enable a superuser recovery account.",
        },
      ]
    : items;
};
