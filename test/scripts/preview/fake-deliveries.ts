import { FORM_TOKEN, htmlPage, redirect } from "./fake-site.ts";

const AGENTS = "/admin/logistics";
const VAN = `${AGENTS}/1`;
const EDIT = `${VAN}/edit`;
const vanPath = (path: string) =>
  path === AGENTS || path === EDIT ? VAN : path;

const form = (action: string, fields: string) =>
  `<form method="post" action="${action}">${FORM_TOKEN}${fields}</form>`;

const deliveryForm = (path: string, saved: URLSearchParams | undefined) => {
  const leg = (name: string) =>
    `<input name="${name}Time" type="time" value="${saved?.get(`${name}Time`) ?? ""}">
     <select name="${name}"><option selected value="${saved?.get(name) ?? ""}"></option></select>`;
  return form(
    path,
    `<textarea name="address">\n</textarea>${leg("logisticsStart")}${leg("logisticsEnd")}`,
  );
};

export const fakeDeliveries = () => {
  const saved = new Map<string, URLSearchParams>();
  const render = (path: string) => {
    const van = saved.get(VAN);
    const name = van?.get("name");
    if (path === AGENTS) {
      const link = name ? `<a href="${VAN}">${name}</a>` : "";
      return htmlPage(form(AGENTS, '<input name="name">') + link);
    }
    if (path === VAN) {
      const checked = van?.getAll("userIds").includes("1") ? " checked" : "";
      return htmlPage(
        form(
          EDIT,
          `<input name="name" value="${name}">
           <label><input${checked} name="userIds" type="checkbox" value="1"> owner (owner)</label>`,
        ),
      );
    }
    return htmlPage(deliveryForm(path, saved.get(path)));
  };
  return async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const post = request.method === "POST";
    const path = post ? vanPath(pathname) : pathname;
    if (
      pathname !== AGENTS &&
      pathname !== (post ? EDIT : VAN) &&
      !/^\/admin\/attendees\/\d+\/logistics$/.test(pathname)
    ) {
      return null;
    }
    if (post) {
      const fields = new URLSearchParams(await request.text());
      // single-assignment-ignore: test fake stores the submitted form
      saved.set(path, fields);
      return redirect(pathname === AGENTS ? AGENTS : path);
    }
    return render(path);
  };
};
