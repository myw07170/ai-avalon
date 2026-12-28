import { useState } from "react";
import type { Group, Harness, Model } from "../core/presets";
import type { ResolvedGroup } from "../core/resolve";
import { bookChoices, useBooks, act, choices } from "./Experience";
import { Check, Select, Num, Text, save, copy, type Data } from "./shared";
import { l } from "./i18n";
const base = { strategy: "situational" as const, unit: "chars" as const, seed: 42, size: null, source: "" };
type Policy = NonNullable<Harness["retrieval"]>;
export function ExperienceEditor({ h, change }: { h: Harness; change: (h: Harness) => void }) {
  const { value } = useBooks();
  const r = h.retrieval ?? base,
    e = h.experience;
  const edit = (p: Partial<Policy>, cfg: Partial<Harness["experience"]> = {}) =>
    change({ ...h, retrieval: { ...r, ...p }, experience: { ...e, ...cfg, learn: false } });
  return (
    <section className="xpEditor">
      <Check
        label={l("Experience use", "使用经验")}
        value={e.use}
        onChange={(use) =>
          !use && !r.source
            ? change({ ...h, retrieval: undefined, experience: { ...e, use } })
            : edit({}, { use })
        }
      />
      {e.use && (
        <>
          <Select
            label={l("Library / Snapshot", "经验库 / 快照")}
            value={r.source}
            onChange={(source) => edit({ source })}
          >
            <option value="">—</option>
            {bookChoices(value)}
          </Select>
          <div className="grid two">
            <Num
              label={l("Library sample size", "候选池条目数")}
              min={0}
              value={r.size}
              placeholder={l("All active", "全部启用条目")}
              onChange={(size) => edit({ size: Number.isNaN(size) ? null : size })}
            />
            <Num label="Retrieval Top-K" max={20} value={e.limit} onChange={(limit) => edit({}, { limit })} />
            <Num
              label={l("Experience budget", "经验预算")}
              max={16000}
              value={e.budget}
              onChange={(budget) => edit({}, { budget })}
            />
            <Select
              label={l("Budget unit", "预算单位")}
              value={r.unit}
              onChange={(unit) => edit({ unit: unit as Policy["unit"] })}
            >
              <option value="chars">{l("Characters", "字符")}</option>
              <option value="tokens">Token</option>
            </Select>
            <Select
              label={l("Retrieval strategy", "检索方式")}
              value={r.strategy}
              onChange={(x) => edit({ strategy: x as Policy["strategy"] })}
            >
              {choices(["none", "random", "situational", "role_aware"])}
            </Select>
            <Num
              label={l("Sampling seed", "抽样种子")}
              min={0}
              value={r.seed}
              onChange={(seed) => edit({ seed })}
            />
          </div>
        </>
      )}
      <small>
        {l(
          "Read-only during play. Generate experience manually in Game Library.",
          "对局期间只读。可在对局历史库中手动生成经验。",
        )}
      </small>
    </section>
  );
}
export function Rates({ model, patch }: { model: Model; patch: (v: Partial<Model>) => void }) {
  const r = model.rates;
  return (
    <div className="wide">
      <Check
        label={l("Configure price per million tokens", "配置每百万 Token 费率")}
        value={!!r}
        onChange={(v) => patch({ rates: v ? { currency: "USD", input: 0, output: 0 } : undefined })}
      />
      {r && (
        <div className="grid three">
          <Text
            label={l("Currency", "币种")}
            value={r.currency}
            onChange={(currency) => patch({ rates: { ...r, currency: currency.toUpperCase() } })}
          />
          {(["input", "output"] as const).map((k) => (
            <Num
              label={k}
              min={0}
              key={k}
              value={r[k]}
              step={0.01}
              onChange={(v) => patch({ rates: { ...r, [k]: v } })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
export function Templates({
  data,
  baseGroup,
  apply,
  strict,
  toggle,
}: {
  data: Data;
  baseGroup: Group;
  apply: (groups: [Group, Group], expected: string[]) => void;
  strict: boolean;
  toggle: (v: boolean) => void;
}) {
  const { value } = useBooks(),
    [kind, choose] = useState(0),
    [a, set] = useState(""),
    [b, other] = useState(""),
    [busy, lock] = useState(false);
  const names = [
    "No Experience vs Frozen Experience",
    "Retrieval Top-K Comparison",
    "Random vs Situational Retrieval",
    "Small vs Large Experience Library",
    "Experience Snapshot Comparison",
  ];
  const snapshots = value?.filter((x) => x.library !== x.id);
  const valid = kind === 4 ? snapshots : value;
  function create() {
    act(async () => {
      lock(true);
      try {
        const h = data.catalog.harnesses.find((x) => x.id === baseGroup.harnessPresetId)!;
        const make = async (i: number) => {
          const x = copy(h);
          x.name = names[kind] + " · " + (i ? "B" : "A");
          x.experience = {
            ...h.experience,
            use: !!i || kind !== 0,
            learn: false,
            limit: kind === 1 && !i ? 2 : 8,
            budget: 1500,
          };
          x.retrieval = {
            ...base,
            source: kind === 4 && i ? b : a,
            strategy: kind === 2 && !i ? "random" : "situational",
            size: kind === 3 ? (i ? 50 : 10) : null,
          };
          const item = await save("harnesses", x, false);
          return { ...baseGroup, harnessPresetId: item.id };
        };
        const groups: [Group, Group] = [await make(0), await make(1)];
        window.dispatchEvent(new Event("focus"));
        apply(
          groups,
          [
            ["experience.use", "retrieval"],
            ["experience.limit"],
            ["retrieval.strategy"],
            ["retrieval.size"],
            ["retrieval.source"],
          ][kind]!,
        );
      } finally {
        lock(false);
      }
    });
  }
  return (
    <div className="xpTemplate">
      <Check
        label={l("Independent test · block training overlap", "独立测试 · 阻止训练与测试重叠")}
        value={strict}
        onChange={toggle}
      />
      <details className="xpTemplate">
        <summary>{l("Experience comparison templates", "经验对照实验模板")}</summary>
        <Select
          label={l("Template", "模板")}
          value={kind}
          onChange={(x) => {
            choose(+x);
            set("");
            other("");
          }}
        >
          {names.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </Select>
        <Select label={l("Source", "经验来源")} value={a} onChange={set}>
          <option value="">—</option>
          {bookChoices(valid)}
        </Select>
        {kind === 4 && (
          <Select label={l("Snapshot B", "快照 B")} value={b} onChange={other}>
            <option value="">—</option>
            {bookChoices(snapshots)}
          </Select>
        )}
        <small>
          {l(
            "Copies group A's harness and model. Creates two saved harness presets.",
            "沿用 A 组模型和基础设置，创建两份 Harness 预设。",
          )}{" "}
          <a href="#experience-libraries">{l("Manage sources", "管理经验来源")}</a>
        </small>
        <button disabled={busy || !a || (kind === 4 && (!b || a === b))} onClick={create}>
          {l("Create and apply presets", "创建并应用预设")}
        </button>
      </details>
    </div>
  );
}
export function Frozen({ groups }: { groups: (ResolvedGroup | null)[] }) {
  return (
    <>
      {groups.map((g, i) => {
        const f = g?.frozen,
          r = g?.harness.retrieval;
        return f && g && r ? (
          <div className="xpSummary" key={i}>
            <b>
              G{i + 1} · {f.name} v{f.revision}
            </b>{" "}
            · {f.games} {l("training games", "训练局")} · {f.pool}/{f.total}{" "}
            {l("pool / library", "候选 / 库")} · {r.strategy} · K ≤ {g.harness.experience.limit} ·{" "}
            {g.harness.experience.budget} {r.unit} · Seed {r.seed}
            <small>{f.hash.slice(0, 14)}</small>
            {f.training?.map((x) => (
              <small key={x.phase + x.currency}>
                {x.phase === "learning" ? l("Source job learning", "来源任务学习") : l("Curation", "整理")} ·{" "}
                {x.known}/{x.calls} · {x.tokens} tokens ·{" "}
                {x.amount == null ? "N/A" : +x.amount.toFixed(8) + " " + x.currency}
              </small>
            ))}
            {!!(f.unknown || f.overlap.length || f.sameSeed) && (
              <p className="warning">
                {l("Training overlap", "训练重叠")} {f.overlap.length} · {l("Repeated seeds", "重复种子")}{" "}
                {f.sameSeed} {f.unknown && l("Unknown sources", "部分来源未知")}{" "}
                {f.overlap.map((k) => (
                  <a key={k} href={"#game-library/" + k}>
                    {k.slice(0, 8)} {f.direct?.includes(k) && l("same game ", "同一局 ")}
                    {f.openingMatches?.includes(k) && l("same opening ", "同开局 ")}
                  </a>
                ))}
              </p>
            )}
          </div>
        ) : null;
      })}
    </>
  );
}
