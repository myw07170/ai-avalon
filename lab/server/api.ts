import {categories as scopes,actions,tags} from "@/lib/ai/harness/experience";
import {bindGame} from "./frozen";
import { createReadStream } from "node:fs";
import example from "../config/replay-example.jsonl?raw";
import { filters } from "../core/replay";
import { forbidden } from "../core/snapshot";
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
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { exportGame, importGame } from "./exchange";
import { lightInspection, decisionDetail, runDecision, libraryInspection } from "./archives";
import { impact, deleteRun } from "./lifecycle";
import { selection } from "./library";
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

async function json(req: IncomingMessage,limit=maxBytes) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new InvalidConfig("Expected JSON.");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new InvalidConfig("Request is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new InvalidConfig("Invalid JSON.");
  }
}
async function importStream(req: IncomingMessage, m: Manager, safe: (v: unknown) => void) {
  if (req.headers["content-type"] !== "application/x-ndjson") throw new InvalidConfig("Expected NDJSON.");
  const counts = { imported: 0, upgraded: 0, skipped: 0, rejected: 0 };
  const decoder = new StringDecoder("utf8");
  let line = "";
  function consume(value: string) {
    if (!value.trim()) return;
    try {
      const data = JSON.parse(value);
      safe(data);
      counts[importGame(m, data)]++;
    } catch {
      counts.rejected++;
    }
  }
  for await (const chunk of req) {
    const rows = (line + decoder.write(chunk)).split("\n");
    line = rows.pop()!;
    if (line.length > 64 * 1024 * 1024) throw new InvalidConfig("Archive line too large.");
    for (const row of rows) {
      consume(row);
      await yieldTurn();
    }
  }
  consume(line + decoder.end());
  return counts;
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
    roleOptions,experience:{scopes,actions,tags},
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
      const [route, search] = path?.split("?", 2) ?? [];
      const params = Object.fromEntries(new URLSearchParams(search));
      const exp=/^\/(experience-libraries|learning-jobs)(?:\/([a-f0-9-]{36}|prepare|estimate))?(?:\/(pause|cancel|candidates|export|history))?$/.exec(route??"");
      if(exp){
        const {libraries:l,learning:j}=runs(),[,area,id,op]=exp;
        const body=method==="POST"?await json(req,16*1024*1024):undefined;
        if(body!==undefined)assertSafe(body);
        if(area==="experience-libraries"){
          if(method==="GET"&&id&&op==="export")return send(200,l.export(id,params.product==="1"));
          if(method==="GET"&&id&&op==="history")return send(200,l.history(id,Number(params.revision)));
          if(method==="GET"&&!op)return send(200,id?l.detail(id):l.list());
          if(method==="POST"&&!id)return send(200,{id:l.change(body)});
        }else{
          if(method==="GET"&&!op)return send(200,id?j.detail(id):j.list(params.archive));
          if(method==="POST"){
            if(id==="estimate")return send(200,j.estimate(body));
            if(id==="prepare")return send(200,j.prepare(body));
            if(!id)return send(200,j.launch(body));
            if(op==="pause"||op==="cancel")return send(200,j.control(id,op));
            if(op==="candidates")return send(200,j.review(id,body));
          }
        }
        return send(404,{error:"Unknown endpoint"});
      }
      if (route?.startsWith("/replay-")) {
        const m = runs(),
          r = m.replay,
          sets = r.sets;
        function reply(value: unknown) {
          assertSafe(value);
          return send(200, value);
        }
        const match = /^\/replay-runs\/([a-f0-9-]{36})\/(progress|results|inspect|pause|cancel|export)$/.exec(
          route,
        );
        if (method === "GET") {
          if (route === "/replay-datasets") return reply(sets.list());
          if (route === "/replay-presets") return reply(r.presets());
          if (route === "/replay-runs") return reply(r.list());
          if (match && match[2] === "progress") return reply(r.progress(match[1]!));
          if (match && match[2] === "results") return reply(r.results(match[1]!));
        }
        if (method === "POST") {
          if (route === "/replay-datasets/import") {
            if (req.headers["content-type"] !== "application/x-ndjson")
              throw new InvalidConfig("Expected NDJSON");
            const chunks: Buffer[] = [];
            let bytes = 0;
            for await (const chunk of req) {
              bytes += chunk.length;
              if (bytes > 256 * 1024 * 1024) throw new InvalidConfig("Dataset too large / 文件过大");
              chunks.push(chunk);
            }
            try {
              return reply(sets.import(Buffer.concat(chunks).toString("utf8")));
            } catch {
              throw new InvalidConfig("Invalid replay dataset / 数据集校验失败");
            }
          }
          const body = await json(req);
          assertSafe(body);
          if (forbidden(body)) throw new InvalidConfig("Unsafe replay data.");
          if (route === "/replay-datasets/example") return reply(sets.import(example));
          if (route === "/replay-datasets/scan") return reply(sets.scan(body));
          if (route === "/replay-datasets/preview") {
            const q = z
              .strictObject({ id: z.uuid(), filter: filters, page: z.int().nonnegative() })
              .parse(body);
            return reply(sets.preview(q.id, q.filter, q.page));
          }
          if (route === "/replay-datasets/cancel")
            return reply(sets.cancel(z.object({ id: z.uuid() }).parse(body).id));
          if (route === "/replay-datasets/freeze") return reply(sets.freeze(body));
          if (route === "/replay-datasets/update") return reply(sets.update(body));
          if (route === "/replay-datasets/details") {
            const q = z.strictObject({ id: z.uuid(), key: z.string(), scan: z.boolean() }).parse(body);
            return reply(sets.details(q.id, q.key, q.scan));
          }
          if (route === "/replay-datasets/export") {
            const { id } = z.strictObject({ id: z.uuid(), confirm: z.literal(true) }).parse(body);
            const text = sets.pack(id);
            assertSafe(text);
            res.writeHead(200, {
              "Content-Type": "application/x-ndjson",
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="replay.jsonl"',
            });
            return res.end(text);
          }
          if (route === "/replay-presets") return reply(r.preset(body));
          if (route === "/replay-runs/prepare") return reply(r.prepare(body));
          if (route === "/replay-runs") return reply(r.launch(body));
          if (match) {
            const id = z.uuid().parse(match[1]),
              op = match[2];
            if (op === "inspect") return reply(r.inspect(id, body));
            if (op === "pause" || op === "cancel") return reply(r.control(id, op));
            if (op === "export") {
              const q = z.strictObject({ detailed: z.boolean(), confirm: z.boolean() }).parse(body);
              const study = r.study(id);
              if ((q.detailed && !q.confirm) || !["completed", "cancelled", "failed"].includes(study.status))
                throw new InvalidConfig("Confirm export after completion / 结束运行后确认导出");
              const info = await m.exports.replay(study, q.detailed);
              res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Length": info.bytes,
                "Content-Disposition": 'attachment; filename="replay-study.zip"',
                "Cache-Control": "no-store",
              });
              return pipeline(createReadStream(info.file), res).catch(() => res.destroy());
            }
          }
        }
        return send(404, { error: "Unknown replay endpoint." });
      }
      if (route?.startsWith("/game-library")) {
        const m = runs(),
          library = m.library;
        if (method === "GET") {
          if (route === "/game-library") {
            const page = library.list(params);
            assertSafe(page);
            return send(200, page);
          }
          const match = /^\/game-library\/([a-f0-9]{64})(\/decision)?$/.exec(route);
          if (match) {
            const data = match[2]
              ? decisionDetail(m, match[1]!, z.string().min(1).max(128).parse(params.decision))
              : libraryInspection(m, match[1]!);
            assertSafe(data);
            return send(200, data);
          }
        }
        if (method === "POST") {
          if (route === "/game-library/import") return send(200, await importStream(req, m, assertSafe));
          const body = await json(req);
          assertSafe(body);
          if (route === "/game-library/replay-impact") {
            const ids = library.ids(selection.parse(body));
            return send(200, {
              retained: m.db.one<{ n: number }>(
                "SELECT count(DISTINCT dataset) n FROM replay_sources WHERE archiveId IN (SELECT value FROM json_each(?))",
                JSON.stringify(ids),
              )!.n,
            });
          }
          if (route === "/game-library/select") return send(200, library.select(body));
          if (route === "/game-library/batch") return send(200, library.update(body));
          if (route === "/game-library/export") {
            const { ids, detailed } = library.export(body);
            async function* lines() {
              for (const id of ids) {
                const data = exportGame(m, id, detailed);
                assertSafe(data);
                yield JSON.stringify(data) + "\n";
                await yieldTurn();
              }
            }
            res.writeHead(200, {
              "Content-Type": "application/x-ndjson",
              "Content-Disposition": 'attachment; filename="avalon-games.jsonl"',
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            });
            return pipeline(Readable.from(lines()), res).catch(() => res.destroy());
          }
        }
        return send(404, { error: "Unknown library endpoint." });
      }
      const remove = /^\/runs\/([a-f0-9-]{36})\/deletion$/.exec(route ?? "");
      if (remove) {
        const id = z.uuid().parse(remove[1]);
        if (method === "GET") return send(200, impact(runs(), id));
        if (method === "POST") {
          const q = z
            .strictObject({ keep: z.boolean(), confirmation: z.string(), runId: z.literal(id) })
            .parse(await json(req));
          return send(200, deleteRun(root, runs(), id, q.keep, q.confirmation));
        }
      }
      const detail = /^\/runs\/([a-f0-9-]{36})\/inspect\/(game-\d+-[12])\/decision$/.exec(route ?? "");
      if (method === "GET" && detail) {
        const ref = z.string().min(1).max(128);
        const q = z.strictObject({ attempt: ref, decision: ref }).parse(params);
        const value = runDecision(runs(), z.uuid().parse(detail[1]), detail[2]!, q.attempt, q.decision);
        assertSafe(value);
        return send(200, value);
      }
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
          const summary = view[2] && params.summary === "1";
          if (summary) delete params.summary;
          const data = view[2]
            ? summary
              ? lightInspection(inspect(runs(), id, view[2], params))
              : inspect(runs(), id, view[2], params)
            : searchGames(runs(), id, params);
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
        const match = /^\/runs\/([0-9a-f-]{36})(?:\/(progress|results|resume|pause|cancel|rerun))?$/.exec(
          path,
        );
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
        const initial = resolveExperiment(store.read().catalog, draft, statuses);
        const resolution = initial.snapshot.groupA.harness.experience.use||initial.snapshot.groupB?.harness.experience.use?bindGame(runs().libraries,initial):initial;
        const preview =
          path === "/preview" && !resolution.errors.length ? safePreview(runs(), resolution) : null;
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
