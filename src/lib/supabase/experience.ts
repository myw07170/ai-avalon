import { z } from "zod";
import { AuthError, requireAuthenticatedUser } from "./auth";
import { createSupabaseAdminClient } from "./route";
import {
  category,
  controls,
  language,
  newEntry,
  snapshotSchema,
  strategy,
  type ExperienceRepository,
  type ExperienceSnapshot,
} from "../ai/harness/experience/model";
import { capacityIssue } from "../ai/harness/experience/selection";
import { PERSONA_CATALOG } from "../persona-catalog";

export class ExperienceError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409,
    readonly details?: unknown,
  ) {
    super(code);
  }
}
export async function experienceRoute(req: Request, run: (user: string) => Promise<unknown>) {
  let headers = new Headers();
  try {
    const auth = await requireAuthenticatedUser(req);
    headers = auth.responseHeaders;
    headers.set("Cache-Control", "private, no-store");
    return Response.json(await run(auth.userId), { headers });
  } catch (e) {
    const failure =
      e instanceof ExperienceError
        ? e
        : e instanceof AuthError
          ? new ExperienceError("AUTH", 401)
          : e instanceof z.ZodError || e instanceof SyntaxError
            ? new ExperienceError("INVALID", 400)
            : new ExperienceError("UNAVAILABLE", 503);
    return Response.json(
      { code: failure.code, details: failure.details },
      { status: failure.status, headers },
    );
  }
}
export async function command<T>(owner: string | null, operation: string, payload: unknown = {}): Promise<T> {
  const { data, error } = await createSupabaseAdminClient().rpc("experience_command", {
    p_user_id: owner,
    p_operation: operation,
    p_payload: payload,
  });
  if (error) throw new ExperienceError("UNAVAILABLE", 503);
  return data as T;
}
export function libraryRepository(owner: string): ExperienceRepository {
  return {
    async read() {
      return snapshotSchema.parse(await command(owner, "read"));
    },
    write(library) {
      return command(owner, "write", { library: snapshotSchema.parse(library) });
    },
  };
}

const names = PERSONA_CATALOG.flatMap((p) => [p.zh.name, p.en.name]).map((n) => n.toLowerCase());
export function containsName(value: unknown, extra: string[] = []) {
  const text = JSON.stringify(value).normalize("NFKC").toLowerCase();
  return [...names, ...extra.map((n) => n.toLowerCase())].some((n) => n.length > 1 && text.includes(n));
}
const revision = z.int().nonnegative();
const edit = controls
  .partial()
  .extend({ revision, strategy: strategy.optional(), language: language.optional() });
const reset = z.strictObject({
  revision,
  category: category.nullable(),
  confirm: z.literal(true),
  includeLocked: z.boolean(),
});
export function manage(library: ExperienceSnapshot, op: string, input: unknown, id?: string) {
  const entries = library.entries;
  if (z.object({ revision }).parse(input).revision !== library.revision)
    throw new ExperienceError("CONFLICT");
  if (op === "reset") {
    const data = reset.parse(input);
    const targets = entries.filter((e) => !data.category || e.category === data.category);
    if (!data.includeLocked && targets.some((e) => e.locked)) throw new ExperienceError("PROTECTED");
    for (const key of category.options)
      if (!data.category || data.category === key)
        library.generations[key] = (library.generations[key] ?? 0) + 1;
    library.entries = entries.filter((e) => !targets.includes(e));
  } else {
    const old = entries.find((e) => e.id === id);
    if (op !== "add" && !old) throw new ExperienceError("MISSING", 404);
    if (op === "delete") {
      z.strictObject({ revision, confirm: z.literal(true) }).parse(input);
      library.entries = entries.filter((e) => e !== old);
      // The frozen entry ID protects this deletion. Other entries in the category can still learn.
    } else {
      const data = edit.parse(input);
      if (data.strategy && containsName(data.strategy)) throw new ExperienceError("INVALID", 400);
      const value = old ?? newEntry(strategy.parse(data.strategy), "USER", language.parse(data.language));
      if (!old) entries.push(value);
      else {
        value.version++;
        value.updatedAt = new Date().toISOString();
        value.updatedBy = "USER";
        if (data.strategy)
          Object.assign(value, data.strategy, { locked: true, language: data.language ?? old.language });
      }
      if (data.mode) value.mode = data.mode;
      if (data.locked !== undefined) value.locked = data.locked;
      id = value.id;
    }
  }
  const issue = capacityIssue(library.entries);
  if (issue) throw new ExperienceError(issue.code, 409, issue);
  return id;
}
export function change(req: Request, op: string, id?: string) {
  return experienceRoute(req, async (user) => {
    const repo = libraryRepository(user);
    const library = await repo.read();
    const changed = manage(library, op, await req.json(), id && z.uuid().parse(id));
    if (!(await repo.write(library))) throw new ExperienceError("CONFLICT");
    return { id: changed, library: { ...library, revision: library.revision + 1 } };
  });
}
