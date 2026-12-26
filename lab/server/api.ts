import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { composeRoles, createConfig, getEvilOptions, MAX_PLAYABLE_PLAYERS, MIN_PLAYERS } from "@/lib/game";
import { categories, idSchema } from "../core/presets";
import { InvalidConfig, resolveExperiment } from "../core/resolve";
import { inspect, preview as safePreview, recordsView, gameView, searchGames } from "./inspect";
import { trend } from "./usage";
import { metrics } from "../core/evaluation";
import { registry } from "../core/research";
import { compareSchema } from "../core/comparison";
import { pipeline } from "node:stream/promises";
import { maxBytes, PresetStore } from "./store";
import { providerContext } from "./providers";
import type { RecordKind } from "../core/records";
import { Manager } from "./manager";

export interface ApiOptions {
  root: string;
  envFile: string;
  port: number;
}
export function defaults(dir: string): ApiOptions {
  return { root: join(dir, "../lab-data"), envFile: join(dir, ".env.local"), port: 5173 };
}
const roleOptions = Array.from({ length: MAX_PLAYABLE_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => {
  const playerCount = i + MIN_PLAYERS;
  return {
    playerCount,
    standard: createConfig(playerCount).roles,
    options: getEvilOptions(playerCount).map((extra) => composeRoles(playerCount, extra)),
  };
});

async function json(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new InvalidConfig("Expected JSON.");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new InvalidConfig("Request is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new InvalidConfig("Invalid JSON.");
  }
}
export function createApi({ root, envFile, port }: ApiOptions) {
  const host = "127.0.0.1:" + port;
  const origin = "http://" + host;
  const provider = providerContext(envFile);
  const { statuses, assertSafe } = provider;
  const store = new PresetStore(root, assertSafe);
  let manager: Manager | undefined;
  const runs = () => (manager ??= new Manager(root, () => store.read().catalog, provider));
  const library = () => ({
    ...store.read(),
    providers: statuses,
    roleOptions,
    metrics,
    metricDefinitions: registry,
  });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    function send(code: number, body: unknown) {
      const content = JSON.stringify(body);
      res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      res.end(content);
    }
    const method = req.method;
    if (
      req.headers.host !== host ||
      req.headers["x-avalon-lab"] !== "1" ||
      ((method !== "GET" || req.headers.origin) && req.headers.origin !== origin) ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
    )
      return send(403, { error: "Local Lab requests only." });
    try {
      const path = req.url;
      if (method === "POST" && (path === "/evaluations/compare" || path === "/exports")) {
        const body = await json(req);
        assertSafe(body);
        if (path === "/exports") return send(202, runs().exports.create(body));
        const { runIds, baselineRunId } = compareSchema.parse(body);
        return send(200, runs().exports.compare(runIds, baselineRunId));
      }
      const download = /^\/exports\/([a-f0-9-]{36})(?:\/files\/([a-f0-9-]{36}))?$/.exec(path ?? "");
      if (method === "GET" && download) {
        const id = z.uuid().parse(download[1]);
        if (!download[2]) return send(200, runs().exports.get(id));
        const { file, stream } = await runs().exports.file(id, z.uuid().parse(download[2]));
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": file.bytes,
          "Content-Disposition": 'attachment; filename="' + file.name + '"',
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        });
        await pipeline(stream, res).catch(() => res.destroy());
        return;
      }
      const evaluation =
        /^\/runs\/([0-9a-f-]{36})\/evaluation(?:\/(quality|observations|pairs|recalculate))?(?:\?([^?]*))?$/.exec(
          path ?? "",
        );
      if (evaluation) {
        const id = z.uuid().parse(evaluation[1]),
          action = evaluation[2],
          service = runs().research;
        if (action !== "pairs" && evaluation[3]) throw new InvalidConfig("Unexpected query.");
        if (method === "POST" && action === "recalculate") {
          z.strictObject({}).parse(await json(req));
          return send(202, service.schedule(id));
        }
        if (method === "GET") {
          if (!action) return send(200, service.job(id));
          if (action === "pairs")
            return send(200, service.pairs(id, Object.fromEntries(new URLSearchParams(evaluation[3]))));
          if (action === "quality" || action === "observations") return send(200, service.ready(id)[action]);
        }
        return send(405, { error: "Unsupported method." });
      }
      if (method === "GET" && path && (path.startsWith("/runs/") || path.startsWith("/usage"))) {
        const [pathname, search] = path.split("?", 2);
        const params = Object.fromEntries(new URLSearchParams(search));
        if (pathname === "/usage/trend") return send(200, trend(runs().db, params));
        const view = /^\/runs\/([0-9a-f-]{36})\/(?:games\/search|inspect\/(game-\d+-[12]))$/.exec(pathname!);
        if (view) {
          const id = z.uuid().parse(view[1]);
          const data = view[2] ? inspect(runs(), id, view[2], params) : searchGames(runs(), id, params);
          assertSafe(data);
          return send(200, data);
        }
        if (pathname === "/usage") return send(200, runs().usage(params));
        const records =
          /^\/runs\/([0-9a-f-]{36})\/(games|pairs|attempts|decisions|calls|events|gameEvents|telemetry|segments)(?:\/([a-z0-9-]+))?$/.exec(
            pathname!,
          );
        if (records) {
          const id = z.uuid().parse(records[1]);
          const kind = records[2] as RecordKind;
          const key = records[3];
          if (!key) {
            const data = recordsView(runs(), id, kind, params);
            assertSafe(data);
            return send(200, data);
          }
          if (kind === "games") {
            const data = gameView(runs(), id, key);
            assertSafe(data);
            return send(200, data);
          }
          if (kind === "pairs") return send(200, runs().pair(id, key));
        }
      }
      if (path?.startsWith("/runs")) {
        const list = /^\/runs(?:\?(.*))?$/.exec(path);
        if (method === "GET" && list)
          return send(200, runs().list(Object.fromEntries(new URLSearchParams(list[1]))));
        const match = /^\/runs\/([0-9a-f-]{36})(?:\/(progress|results|resume|pause|cancel|rerun))?$/.exec(path);
        if (method === "GET" && match) {
          const id = z.uuid().parse(match[1]);
          if (!match[2]) return send(200, runs().view(id));
          if (match[2] === "progress") return send(200, runs().progress(id));
          if (match[2] === "results") return send(200, runs().results(id));
        }
        if (method === "POST") {
          const body = await json(req);
          assertSafe(body);
          if (path === "/runs/prepare") return send(200, runs().prepare(body));
          if (path === "/runs") return send(202, runs().launch(body, "start"));
          if (match) {
            const id = z.uuid().parse(match[1]);
            const op = match[2];
            if (op === "resume" || op === "rerun") return send(202, runs().launch(body, op, id));
            if (op === "pause" || op === "cancel") {
              z.strictObject({}).parse(body);
              return send(202, runs()[op](id));
            }
          }
        }
      }
      if (path === "/catalog" && method === "GET") return send(200, library());
      if (method === "POST" && (path === "/resolve" || path === "/preview")) {
        const input = await json(req);
        assertSafe(input);
        const draft =
          typeof input === "object" && input && "id" in input && input.id === ""
            ? { ...input, id: "draft" }
            : input;
        const resolution = resolveExperiment(store.read().catalog, draft, statuses);
        const preview = path === "/preview" && !resolution.errors.length ? safePreview(runs(), resolution) : null;
        return send(200, { ...resolution, preview });
      }
      const importing = /^\/import\/([a-z]+)$/.exec(path ?? "");
      if (method === "POST" && importing) {
        const category = z.enum(categories).parse(importing[1]);
        return send(200, store.save(category, await json(req), undefined, true));
      }
      const match = /^\/presets\/([a-z]+)(?:\/([a-z0-9_-]+))?$/.exec(path ?? "");
      if (match) {
        const category = z.enum(categories).parse(match[1]);
        const id = match[2] && idSchema.parse(match[2]);
        if (method === "GET" && id) {
          const item = store.read().catalog[category].find((p) => p.id === id);
          return item ? send(200, item) : send(404, { error: "Unknown preset." });
        }
        if ((method === "POST" && !id) || (method === "PUT" && id))
          return send(200, store.save(category, await json(req), id));
        if (method === "DELETE" && id) {
          const { version } = z.strictObject({ version: z.int().positive() }).parse(await json(req));
          store.remove(category, id, version);
          return send(200, { deleted: true });
        }
      }
      send(404, { error: "Unknown Lab endpoint." });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const issues = error.issues.map(
          (i) =>
            (i.path.join(".") || "Preset") +
            ": " +
            (i.code === "unrecognized_keys" ? "Unknown field." : i.message),
        );
        return send(400, {
          error: issues.join(" "),
          fields: error.issues.map((i) => ({ path: i.path.join("."), code: i.code })),
        });
      }
      if (error instanceof InvalidConfig) return send(400, { error: error.message });
      send(500, { error: "Unable to process the request. Check local Lab files and permissions." });
    }
  };
  return Object.assign(handle, { initialize: runs, close: () => manager?.close() });
}
