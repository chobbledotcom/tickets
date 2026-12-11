export type TabItem = {
  active?: boolean;
  href: string;
  label: string;
};

/** The list items of a link list, with the current page marked. */
export const LinkItems = ({
  links,
}: {
  links: readonly TabItem[];
}): JSX.Element => (
  <>
    {links.map((link) => (
      <li>
        <a
          aria-current={link.active ? "page" : undefined}
          class={link.active ? "active" : undefined}
          href={link.href}
        >
          {link.label}
        </a>
      </li>
    ))}
  </>
);

/** A strip of links to real pages, with the current page marked. */
export const TabStrip = ({
  label,
  tabs,
}: {
  label: string;
  tabs: readonly TabItem[];
}): JSX.Element => (
  <nav aria-label={label} class="entity-tabs">
    <ul>
      <LinkItems links={tabs} />
    </ul>
  </nav>
);
