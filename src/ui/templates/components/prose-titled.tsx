import type { Child } from "#jsx/jsx-runtime.ts";

/** A prose block with one heading above its content. */
export const ProseTitle = ({
  as,
  children,
  level,
  title,
}: {
  as: "article" | "div";
  children?: Child;
  level: 1 | 2;
  title: string;
}): JSX.Element => {
  const Tag = as;
  return (
    <Tag class="prose">
      {level === 1 ? <h1>{title}</h1> : <h2>{title}</h2>}
      {children}
    </Tag>
  );
};
