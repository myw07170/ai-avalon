import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { deepStrictEqual } from "node:assert/strict";
import { evaluate, type Evaluation } from "../core/engine";
import { recordSchema, version, type ResearchRecord } from "../core/research";

import { decodeReplay } from "./replay-export";
async function main() {
  const file = process.argv[2];
  if (!file) throw Error("Expected records.jsonl");
  const input = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity })[
    Symbol.asyncIterator
  ]();
  const results: Evaluation[] = [];
  async function* records(first: string): AsyncGenerator<ResearchRecord> {
    let line = first;
    for (;;) {
      const raw = JSON.parse(line);
      if (raw.schemaVersion !== 1 || raw.evaluationVersion !== version) throw Error("Unsupported version");
      const record = recordSchema.parse(raw);
      yield record;
      if (record.type === "end") return;
      const next = await input.next();
      if (next.done) throw Error("Truncated input");
      line = next.value;
    }
  }
  for (;;) {
    const line = await input.next();
    if (line.done) break;
    if (JSON.parse(line.value).format === "replay-study-v1") {
      await input.return?.();
      const value = decodeReplay((await readFile(file, "utf8")).trim().split(/\r?\n/));
      const expected = await readFile(join(dirname(file), "evaluations.json"), "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (expected) {
        deepStrictEqual(JSON.parse(JSON.stringify(value)), JSON.parse(expected));
        console.error("Verified replay.");
      }
      console.log(JSON.stringify(value, null, 2));
      return;
    }
    results.push(await evaluate(records(line.value)));
  }
  if (!results.length) throw Error("Empty file");
  const expected = await readFile(join(dirname(file), "evaluations.json"), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (expected !== undefined) {
    deepStrictEqual(JSON.parse(JSON.stringify(results)), JSON.parse(expected));
    console.error("Verified " + results.length + " evaluation(s).");
  }
  console.log(JSON.stringify(results, null, 2));
}
main().catch(() => {
  console.error("Cannot reproduce evaluation. Check input, versions and reference results.");
  process.exitCode = 1;
});
