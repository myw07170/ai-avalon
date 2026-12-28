import { differences, type Comparison } from "../core/comparison";
import { registry, type Row } from "../core/research";

const messages: Record<string, [string, string]> = {
  mock_only: [
    "离线模拟仅验证工程流程，不能评价远程模型能力。",
    "Mock validates the workflow only. It cannot measure remote model ability.",
  ],
  partial_run: ["阶段性结果，存在选择偏差风险。", "Provisional results may be subject to selection bias."],
  legacy: ["旧版数据存在未采集字段。", "Legacy records lack some observations."],
  missing_records: ["部分原始记录不完整，请核对覆盖率。", "Incomplete records. Check coverage."],
  missing_observations: ["存在缺失观测。", "Some observations are missing."],
  uncertain_calls: ["请求状态不确定或与预算记录不一致。", "Unknown calls or inconsistent reservations."],
  partial_tokens: ["Token 仅为已知小计。", "Token totals are known subtotals."],
  incomplete_pairs: ["主要对抗分析排除了不完整配对。", "The primary comparison excludes incomplete pairs."],
  small_sample: ["完整配对少于 30，区间可能不稳定。", "Fewer than 30 pairs. Intervals may be unstable."],
  degenerate: ["观测配对效应全部相同，区间退化。", "Identical observed effects give a degenerate interval."],
  available: ["可用", "Available"],
  partial: ["部分可用", "Partial"],
  unavailable: ["数据不足", "Unavailable"],
  not_applicable: ["不适用", "Not applicable"],
};
const esc = (v: unknown) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const md = (v: unknown) =>
  esc(v)
    .replace(/[\\`*_[\]{}()!|~#]/g, (c) => "\\" + c)
    .replace(/[\r\n]+/g, "<br>");
const fmt = (v: number | null, rate = false) =>
  v === null ? "N/A" : rate ? (v * 100).toFixed(2) + "%" : String(Number(v.toFixed(4)));
const ci = (v: [number, number] | null) => (v ? v.map((n) => fmt(n, true)).join(" … ") : "N/A");
const css = `
*{box-sizing:border-box}body{max-width:1120px;margin:auto;padding:4vw;color:#182f39;font:15px/1.55 system-ui,sans-serif}
header{border-top:7px solid #12695d;padding:22px 0 12px;letter-spacing:.2em;font-weight:700;color:#12695d}
h1{font-size:2.1rem;margin:0 0 24px}h2{margin-top:36px;border-bottom:1px solid #bdd2cd;padding-bottom:8px}h3{color:#12695d}
table{font-size:13px;width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:7px 9px;text-align:left;border-bottom:1px solid #d8e4e2;overflow-wrap:anywhere}
th{background:#e6f2ee}tr:nth-child(even){background:#f5f8f8}p,h2,h1{overflow-wrap:anywhere}
svg{width:100%;max-width:690px;font:14px system-ui}figure{margin:20px 0}
@media print{@page{size:A4 landscape;margin:12mm}body{padding:0;font-size:10pt}table{font-size:8pt}tr,figure{break-inside:avoid}h2,h3{break-after:avoid}thead{display:table-header}}
`;
function chart(rows: Row[], label: string) {
  const rates = rows.filter(
    (r) =>
      ["G01", "G02", "G03", "G06", "G07", "G08", "R01", "R03", "R04", "R05"].includes(r.id) &&
      r.value !== null &&
      r.field !== "randomBaseline" &&
      r.unit === "rate",
  );
  if (!rates.length) return "";
  return (
    "<figure><figcaption>" +
    esc(label) +
    '</figcaption><svg role="img" aria-label="' +
    esc(label) +
    '" viewBox="0 0 690 ' +
    (rates.length * 28 + 6) +
    '">' +
    rates
      .map(
        (
          r,
          i,
        ) => `<g transform="translate(0 ${i * 28})"><text x="0" y="18">${esc(r.id + " " + (r.group ?? "") + " " + r.field)}</text>
  <rect x="260" y="5" width="345" height="14" fill="#e3eae9"/><rect x="260" y="5" width="${345 * r.value!}" height="14" fill="${r.group === "B" ? "#ad6025" : "#147467"}"/>
  <text x="617" y="18">${fmt(r.value, true)}</text></g>`,
      )
      .join("") +
    "</svg></figure>"
  );
}
export function report(comparison: Comparison, language: "en" | "zh", html: boolean) {
  const zh = language === "zh",
    l = (cn: string, en: string) => (zh ? cn : en);
  const text = html ? esc : md;
  const lines: string[] = [];
  const title = l("AI Avalon 实验研究报告", "AI Avalon research report");
  if (html)
    lines.push(
      `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>${css}</style></head><body><header>AI AVALON / LAB</header>`,
    );
  function heading(v: string, n = 2) {
    lines.push(html ? `<h${n}>${text(v)}</h${n}>` : "#".repeat(n) + " " + text(v));
  }
  function p(v: string) {
    lines.push(html ? "<p>" + text(v) + "</p>" : text(v));
  }
  const cell = (v: unknown) => text(v == null ? "N/A" : typeof v === "object" ? JSON.stringify(v) : String(v));
  function table(headers: string[], rows: unknown[][]) {
    if (!rows.length) return;
    if (html) {
      const row = (values: unknown[], tag: string) =>
        "<tr>" + values.map((v) => "<" + tag + ">" + cell(v) + "</" + tag + ">").join("") + "</tr>";
      lines.push(
        "<table><thead>" +
          row(headers, "th") +
          "</thead><tbody>" +
          rows.map((r) => row(r, "td")).join("") +
          "</tbody></table>",
      );
    } else
      lines.push(
        [headers, headers.map(() => "---"), ...rows].map((r) => "| " + r.map(cell).join(" | ") + " |").join("\n"),
      );
  }
  const fields = (obj: object) => table([l("项目", "Field"), l("取值", "Value")], Object.entries(obj));
  heading(title, 1);
  p(
    l(
      "描述性分析。组间差异不能直接解释为因果收益。远程输出可能不确定。",
      "Descriptive analysis. Differences do not establish causality. Remote outputs may vary.",
    ),
  );
  if (comparison.comparisons.length) {
    heading(l("跨运行比较", "Cross-run comparison"));
    p(l("基准运行 ", "Baseline ") + comparison.baselineRunId);
    p(
      l(
        "差值为当前运行减基准，比例差使用百分点。样本未经合并。",
        "Current minus baseline. Rate changes are percentage points. Samples remain separate.",
      ),
    );
    for (const c of comparison.comparisons) {
      heading(c.runId, 3);
      p(l("可比性警告 ", "Comparability warnings ") + (c.warnings.join(", ") || "—"));
      table(
        [l("配置差异", "Configuration"), l("基准", "Baseline"), l("当前", "Current")],
        c.changes.map((x) => [x.path, x.before, x.after]),
      );
      table(["Token",l("基准","Baseline"),l("当前","Current"),"Δ",l("节省","Saving")],
        c.tokenDeltas.map(x=>[x.key,fmt(x.baseline),fmt(x.current),fmt(x.delta),fmt(x.saving,true)]));
      table(
        [l("指标与范围", "Metric and scope"), l("基准", "Baseline"), l("当前", "Current"), l("差值", "Difference")],
        c.deltas.map((d) => [
          d.key,
          fmt(d.baseline, d.unit === "rate"),
          fmt(d.current, d.unit === "rate"),
          d.unit === "rate" ? fmt(d.delta * 100) + " pp" : fmt(d.delta),
        ]),
      );
    }
  }
  for (const { run, result } of comparison.studies) {
    const { experiment: e, scenario, groupA, groupB } = run.snapshot;
    const q = result.quality,
      effect = result.effect;
    heading(e.name);
    p("Run " + run.runId + " · " + run.status + " · " + e.experimentMode + " · " + e.executionMode);
    for (const warning of q.warnings) p(messages[warning]?.[zh ? 0 : 1] ?? warning);
    const missing = l("未提供", "Not supplied");
    fields({
      [l("研究问题", "Research question")]: e.researchQuestion || missing,
      [l("假设", "Hypothesis")]: e.hypothesis || missing,
      [l("说明", "Description")]: e.description || missing,
      [l("实验配置", "Experiment")]: e.id + " v" + e.version,
      [l("种子范围", "Seed range")]:
        e.seedStart + " – " + (e.seedStart + e.seedCount - 1) + " (n = " + e.seedCount + ")",
      [l("场景", "Scenario")]:
        scenario.id + " v" + scenario.version + " · " + scenario.playerCount + " · " + scenario.locale,
      [l("角色池", "Roles")]: scenario.roles.join(", "),
      [l("否决上限 / 末轮强制通过", "Rejection limit / force last")]:
        scenario.maxRejects + " / " + scenario.forcePassOnLastAttempt,
      [l("任务人数 / 失败阈值", "Team size / failures required")]: run.snapshot.missions
        .map((m) => m.teamSize + "/" + m.failsRequired)
        .join(" · "),
      [l("游戏并发数", "Game concurrency")]: e.concurrency,
      ...(e.executionMode === "remote" && {
        [l("模型请求并发数", "Request concurrency")]: e.requestConcurrency ?? e.concurrency,
      }),
      [l("调用预算", "Call budget")]: e.maxApiCalls,
      [l("预期差异", "Expected differences")]: e.expectedDifferences?.join(", ") || "—",
      [l("评价配置", "Evaluation preset")]:
        result.preset.id +
        " v" +
        result.preset.version +
        " · " +
        Object.entries(result.preset.modules)
          .filter(([, on]) => on)
          .map(([k]) => k)
          .join(", "),
    });
    heading(l("方法与受控变量", "Methods and controls"), 3);
    p(
      groupB
        ? l(
            "按种子交换阵营。配对固定角色、座位、人设、首任队长、语言和规则。主要分析仅使用两局均合法完成的交换配对。",
            "Swap factions per seed, holding roles, seats, personas, first leader, language and rules fixed. Primary analysis requires two valid swapped games.",
          )
        : l("自对弈每个种子一局，按阵营报告。", "Self-play uses one game per seed, reported by faction."),
    );
    const settings = (g: typeof groupA) => ({
      Harness: g.harness.id + " v" + g.harness.version,
      Model: g.model.id + " v" + g.model.version,
      Provider: g.provider.id + " v" + g.provider.version,
      model: g.model.model,
      temperature: g.model.temperature,
      maxTokens: g.model.maxTokens,
      ...(e.executionMode === "remote" && {
        [l("深度思考", "Deep thinking")]: g.model.enableThinking === undefined
          ? l("供应商默认值", "Provider default") : g.model.enableThinking ? l("开启", "On") : l("关闭", "Off"),
        [l("思考预算（Token）", "Thinking budget (tokens)")]: g.model.enableThinking
          ? g.model.thinkingBudget ?? l("供应商默认值", "Provider default") : "—",
      }),
      timeoutMs: g.model.timeoutMs,
      maxRetries: g.model.maxRetries,
      persona: g.harness.context.includePersona,
      perspective: g.harness.context.includePerspective,
      history: g.harness.context.history,
      memory: g.harness.memory,
      experience: g.harness.experience,
      retrieval:g.harness.retrieval??null, frozen:g.frozen??null, rates:g.model.rates??null,
      prompt: g.harness.prompt??{expression:"standard",contextStrategy:"standard"},
    });
    const a = settings(groupA),
      b = groupB && settings(groupB);
    table(
      [l("配置", "Settings"), "A", ...(b ? ["B"] : [])],
      Object.entries(a).map(([k, v]) => [k, v, ...(b ? [Reflect.get(b, k)] : [])]),
    );
    if (groupB)
      table(
        [l("组间差异", "Group differences"), "A", "B"],
        differences(groupA, groupB)
          .filter((x) => !x.path.endsWith(".description"))
          .map((x) => [x.path, x.before, x.after]),
      );
    heading(l("样本与质量", "Samples and quality"), 3);
    const coverage = (x: typeof q.pairCoverage) => x.numerator + " / " + x.denominator + " · " + fmt(x.value, true);
    fields({
      [l("有效 / 计划局", "Valid / planned games")]: q.valid + " / " + q.planned,
      [l("启动 / 完成 / 失败 / 取消 / 中断", "Started / completed / failed / cancelled / interrupted")]: [
        q.started,
        q.completed,
        q.failed,
        q.cancelled,
        q.interrupted,
      ].join(" / "),
      [l("未启动 / 未生成", "Not started / not generated")]: q.notStarted + " / " + q.notGenerated,
      [l("尝试 / 重跑", "Attempts / replays")]: q.attempts + " / " + q.replayed,
      [l("完整配对", "Pair coverage")]: groupB ? coverage(q.pairCoverage) : "N/A",
      [l("排除原因（可重叠）", "Exclusions (may overlap)")]:
        Object.entries(q.excluded)
          .map(([k, v]) => k + " × " + v)
          .join(", ") || "—",
      [l("无效终局 / 缺失尝试 / 分组缺失决策", "Invalid endings / missing attempts / unattributed decisions")]: [
        q.invalid,
        q.missingAttempts,
        q.unknownDecisionGroup,
      ].join(" / "),
      [l("完整 Token 覆盖率", "Complete token coverage")]: coverage(q.tokenCoverage),
    });
    if (effect) {
      heading(l("主要效应 · 平衡胜率 A−B", "Primary effect · balanced win rate A−B"), 3);
      const pp = (v: number) => fmt(v * 100) + l(" 个百分点", " pp");
      p(
        (effect.value == null ? "N/A" : pp(effect.value)) +
          " · 95% CI " +
          (effect.confidence95?.map(pp).join(" … ") ?? "N/A") +
          " · n = " +
          effect.sampleSize,
      );
      p(
        l(
          "以完整配对为重采样单位，保留配对内两局。少于两对不估计区间。",
          "Bootstrap retains both games in each sampled pair. No interval below two pairs.",
        ),
      );
      p(
        effect.algorithm +
          " · " +
          l("重采样次数 ", "Resamples ") +
          effect.iterations +
          " · " +
          l("随机种子 ", "Seed ") +
          effect.seed,
      );
    }
    p(
      l(
        "比例列保留分子和分母。独立比例使用 Wilson 95% 区间。N/A 表示无可用估计。",
        "Rates include counts. Independent proportions use Wilson 95% intervals. N/A indicates no estimate.",
      ),
    );
    for (const [scope, label] of [
      ["complete_pairs", l("完整配对", "Complete pairs")],
      ["all_valid_games", l("全部有效局", "All valid games")],
      ["run", l("运行可靠性与效率", "Reliability and efficiency")],
    ]) {
      const rows = result.metrics.filter((m) => m.scope === scope && m.status !== "disabled");
      if (!rows.length) continue;
      heading(label!, 3);
      if (html) lines.push(chart(rows, label!));
      table(
        [
          l("指标", "Metric"),
          l("组", "Group"),
          l("分项", "Field"),
          l("值", "Value"),
          l("单位", "Unit"),
          l("分子 / 分母", "Num / den"),
          "n",
          l("覆盖", "Coverage"),
          "95% CI",
          l("状态", "Status"),
        ],
        rows.map((r) => [
          r.id + " " + registry.find((x) => x.id === r.id)!.name[language],
          r.group ?? "—",
          r.field,
          fmt(r.value, r.unit === "rate"),
          r.unit,
          r.denominator === null ? "—" : (r.numerator ?? "N/A") + " / " + r.denominator,
          r.sampleSize,
          r.coverage.numerator + "/" + r.coverage.denominator,
          ci(r.confidence95),
          messages[r.status]?.[zh ? 0 : 1] ?? r.status,
        ]),
      );
    }
    heading(l("资源与 Harness 观测", "Resources and Harness observations"), 3);
    p(
      l(
        "累计资源含所有尝试。每局指标仅含完成尝试。未知用量不计为零。",
        "Totals cover all attempts. Per-game metrics use completed attempts only. Unknown usage is not zero.",
      ),
    );
    const overall = l("整体", "Overall");
    table(
      [
        l("组", "Group"),
        l("范围", "Scope"),
        l("调用", "Calls"),
        l("未知", "Uncertain"),
        l("重试", "Retries"),
        l("输入", "Input"),
        l("输出", "Output"),
        l("合计", "Total"),
        l("派生", "Derived"),
      ],
      result.observations.flatMap(({ group, resources }) =>
        Object.entries(resources)
          .filter(([k, v]) => k === "all" || v.reserved)
          .map(([k, v]) => [
            group ?? overall,
            k,
            v.calls,
            v.uncertain,
            v.retries,
            v.sum.inputTokens,
            v.sum.outputTokens,
            v.sum.totalTokens,
            v.derived,
          ]),
      ),
    );
    p(
      l(
        "重跑是各状态尝试的子集。观测统计按决策计，缺少回调的字段显示为 N/A。",
        "Replays overlap attempt statuses. Observations are per decision. Absent callbacks yield N/A.",
      ),
    );
    table(
      [
        l("组", "Group"),
        l("已提交", "Committed"),
        l("未提交", "Uncommitted"),
        l("自动", "Automatic"),
        "History",
        "Memory",
        "Reflection",
        "Experience",
      ],
      result.observations.map((o) => [
        o.group ?? overall,
        o.committed,
        o.uncommitted,
        o.automatic,
        ...[o.coverage.history, o.coverage.memory, o.coverage.reflection, o.coverage.experience].map(coverage),
      ]),
    );
    if(result.experience){
      heading(l("冻结经验与引用","Frozen experience and references"),3);
      table(Object.keys(result.experience[0]!),result.experience.map(x=>Object.values(x)))
    }
    const columns = result.observations.map((o) => o.group ?? overall);
    p(
      l(
        "数值字段按已观测决策报告均值和样本量，布尔字段报告为真比例，分类字段报告次数。",
        "Numeric fields show means and sample sizes. Boolean fields show fractions true. Categories show counts.",
      ),
    );
    for (const key of ["history", "memory", "reflection", "experience", "parse", "errors"] as const) {
      const keys = new Set(result.observations.flatMap((o) => Object.keys(o[key])).filter((k) => !k.endsWith("Known")));
      table(
        [key, ...columns],
        [...keys].map((k) => [
          k,
          ...result.observations.map((o) => {
            const stats = o[key],
              n = stats[k + "Known"];
            return n ? fmt(stats[k]! / n) + " (n=" + n + ")" : (stats[k] ?? null);
          }),
        ]),
      );
    }
    heading(l("Token 分析","Token Analysis"),3);
    p(result.tokenAnalysis.tokenizer+l(" · 本地代理估算。实际用量来自供应商，缺失不补零。缓存和推理是子项。"," · Local proxy estimates. Provider usage excludes missing values. Cached and reasoning are subsets."));
    const tr=result.tokenAnalysis.rows;
    table([l("维度","Dimension"),l("分类","Value"),l("调用","Calls"),"Input","Output","Total",l("派生次数","Derived"),"Cached","Reasoning",l("总量覆盖","Total coverage")],
      tr.map(r=>[r.dimension,r.key,r.calls,r.inputTokens,r.outputTokens,r.totalTokens,r.derived,r.cachedTokens,r.reasoningTokens,r.known.totalTokens+"/"+r.reserved]));
    table([l("维度","Dimension"),l("分类","Value"),l("每决策","Per decision"),l("每局","Per game"),l("估算输入均值","Mean base estimate"),l("请求估算","Request estimate"),l("重试增量","Retry extra"),l("超限次数","Over budget")],
      tr.map(r=>[r.dimension,r.key,fmt(r.perDecision),fmt(r.perGame),fmt(r.meanBase),r.estimatedInput,r.retryTokens,r.overBudget]));
    const total=tr[0]!;
    if(html&&total.profiles){
      const chartRows=tr.filter(r=>r.dimension==="action"&&r.meanBase!=null);
      const max=Math.max(1,...chartRows.map(r=>r.meanBase!));
      const title=l("各动作平均基础输入估算","Mean estimated base input by action");
      lines.push(`<figure><figcaption>${title}</figcaption><svg role="img" aria-label="${title}" viewBox="0 0 690 ${chartRows.length*28+6}">`+
        chartRows.map((r,i)=>`<g transform="translate(0 ${i*28})"><text y="18">${esc(r.key)}</text><rect x="195" y="5" width="${400*r.meanBase!/max}" height="14" fill="#147467"/><text x="612" y="18">${Math.round(r.meanBase!)}</text></g>`).join("")+"</svg></figure>");
    }
    table([l("模块","Module"),l("估算","Estimated"),l("占比","Share")],Object.entries(total.modules).map(([k,v])=>[k,v,fmt(v/total.moduleTotal,true)]));
    fields({joinDelta:total.joinDelta,excessTokens:total.excessTokens,profiles:total.profiles,completeGames:total.completeGames,completeDecisions:total.completeDecisions});
    heading(l("版本与复现", "Versions and reproduction"), 3);
    fields({
      gitCommit: run.gitCommit,
      dirty: run.dirty,
      build: run.build,
      rng: run.rng,
      schemaVersion: run.schemaVersion,
      createdAt: run.createdAt,
      revision: result.revision,
      evaluationVersion: result.evaluationVersion,
      generatedAt: result.generatedAt,
    });
    p(
      l(
        "完整包解压后使用 Node.js 24 执行 node recalculate.mjs records.jsonl。",
        "Extract the bundle and run node recalculate.mjs records.jsonl with Node.js 24.",
      ),
    );
  }
  heading(l("指标定义", "Metric definitions"));
  table(
    ["ID", l("统计单位", "Sample unit"), l("定义", "Definition")],
    registry
      .filter((x) => comparison.studies.some((s) => s.result.preset.modules[x.module]))
      .map((x) => [x.id, x.statisticalUnit, x.definition[language]]),
  );
  if (html) lines.push("</body></html>");
  return lines.join("\n\n") + "\n";
}
