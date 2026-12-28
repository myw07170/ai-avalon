import { createRoot } from "react-dom/client";
import { useState, useEffect } from "react";
import {Replay} from "./Replay";
import {GameLibrary} from "./GameLibrary";
import { LibraryPage } from "./Library";
import { Setup } from "./Setup";
import { RunList, RunPage } from "./Runs";
import { Compare } from "./Research";
import { Usage, UsageSummary } from "./Usage";
import {
  api,
  copy,
  discardChanges,
  presetName,
  kinds,
  errorText,
  modeNames,
  type Data,
  type Actions,
} from "./shared";
import type { Experiment } from "../core/presets";
import { t, label, l, language, setLanguage } from "./i18n";
import "./style.css";
import "./workspace.css";

import {Books} from "./Experience";
import {Jobs} from "./LearningJobs";
const pages = {
  dashboard: ["Dashboard", "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"],
  "experiment-setup": ["Experiment Setup", "M9 3h6M10 3v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8"],
  runs: ["Runs", "M4 6h16M4 12h16M4 18h16M1 6h.1M1 12h.1M1 18h.1"],
  "game-library":["Game Library","M3 4h18v4H3zM5 8v12h14V8M9 12h6"],
  "experience-libraries":["Experience Libraries","M3 4h7v16H3zM13 5l5-1 3 15-5 1Z"],
  "learning-jobs":["Learning Jobs","M3 6h18M3 12h10M3 18h8M14 16l3 3 5-7"],
  "replay-datasets":["Replay Datasets","M4 4h16v5H4zM4 12h16v8H4zM8 16h5"],
  "decision-replay":["Decision Replay","M4 11a8 8 0 1 1 2 7M4 4v7h6M11 9l5 3-5 3Z"],
  compare: ["Compare", "M4 4h5v16H4zM15 4h5v16h-5zM12 2v20"],
  usage: ["Usage", "M3 20V4m0 16h18M7 16v-4m5 4V6m5 10V9"],
  presets: ["Presets", "M4 4h16v5H4zM4 13h16v7H4zM8 16h3"],
} as const;
function Dashboard({ data, open }: Actions) {
  const list = data.catalog.experiments;
  const recent = list
    .filter((e) => Object.hasOwn(data.modified, e.id))
    .sort((a, b) => data.modified[b.id]! - data.modified[a.id]!)
    .slice(0, 5);
  return (
    <>
      <div className="heading">
        <h1>{t("Dashboard")}</h1>
        <button className="primary" onClick={() => open(copy(list[0]!, true))}>
          {t("+ New experiment")}
        </button>
      </div>
      <RunList recent />
      <div className="columns">
        <section className="panel templates">
          <div className="bar">
            <h2>{t("Quick start")}</h2>
            <small>{t("Start from a preset")}</small>
          </div>
          {list
            .filter((e) => !Object.hasOwn(data.modified, e.id))
            .sort(
              (a, b) =>
                Number(b.id === "reflection-comparison-v1") - Number(a.id === "reflection-comparison-v1"),
            )
            .map((e) => (
              <button className="entry" key={e.id} onClick={() => open(e)}>
                <span>
                  {presetName(e, list)}
                  <small>
                    {label(modeNames[e.experimentMode])} ·{" "}
                    {e.groupA.modelPresetId ? e.seedCount + " " + t("Seeds") : t("Select models")}
                  </small>
                </span>
                {e.groupB ? (
                  <span className="swap">
                    <b>A</b> ⇄ <b>B</b>
                  </span>
                ) : (
                  <span className="swap">
                    <b>A</b> ↻
                  </span>
                )}
                <span>→</span>
              </button>
            ))}
        </section>
        <div>
          <section className="panel">
            <div className="bar">
              <h2>{t("Lab environment")}</h2>
              <a href="#usage">{t("Usage")} →</a>
            </div>
            <UsageSummary />
          </section>
          <section className="panel">
            <h2>{t("Recently edited")}</h2>
            {!recent.length && <p>{t("No saved experiments yet.")}</p>}
            {recent.map((e) => (
              <button key={e.id} className="entry" onClick={() => open(e)}>
                <span>
                  {presetName(e, list)}
                  <small>{new Date(data.modified[e.id]!).toLocaleString(language)}</small>
                </span>
                v{e.version}
              </button>
            ))}
          </section>
        </div>
      </div>
    </>
  );
}
function restored(key: string): Experiment | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}
function App() {
  const [hash, route] = useState(location.hash);
  const [lang, choose] = useState(language);
  const [menu, toggle] = useState(false);
  const [data, set] = useState<Data>();
  const [initial, remember] = useState(() => restored("lab.original"));
  const [draft, keep] = useState(() => restored("lab.draft"));
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const [raw, id, tab, game] = hash.slice(1).split("?")[0]!.split("/");
  const category = raw === "models-providers" ? "models" : (kinds.find((k) => k === id) ?? "harnesses");
  useEffect(() => {
    if (raw === "models-providers") location.replace("#presets/models");
  }, [raw]);
  const page = (
    raw === "models-providers" ? "presets" : raw && Object.hasOwn(pages, raw) ? raw : "dashboard"
  ) as keyof typeof pages;
  const run = page === "runs" && id;
  const title = game || page==="game-library"&&id
    ? t("Game Inspector")
    : run
      ? label(tab ? tab[0]!.toUpperCase() + tab.slice(1) : "Monitor")
      : t(pages[page][0]);
  async function refresh() {
    try {
      set(await api<Data>("catalog"));
      fail("");
    } catch (e) {
      fail(errorText(e));
    }
  }
  useEffect(() => {
    void refresh();
    document.documentElement.lang = language;
    function change() {
      route(location.hash);
      toggle(false);
    }
    window.addEventListener("hashchange", change);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const path = hash.split("?")[0];
  useEffect(() => {
    if (menu) document.querySelector<HTMLButtonElement>("aside nav button")?.focus();
  }, [menu]);
  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelector("main")?.focus({ preventScroll: true });
  }, [path]);
  useEffect(() => {
    document.title = title + " · AI Avalon Lab";
  }, [title]);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => notify(""), 3000);
      return () => clearTimeout(timer);
    }
  }, [notice]);
  useEffect(() => {
    sessionStorage.setItem("lab.original", JSON.stringify(initial ?? null));
    sessionStorage.setItem("lab.draft", JSON.stringify(draft ?? null));
  }, [initial, draft]);
  function open(e: Experiment) {
    if (draft && JSON.stringify(initial) !== JSON.stringify(draft) && !discardChanges()) return;
    remember(structuredClone(e));
    keep(undefined);
    location.hash = "experiment-setup";
  }
  const actions = data && { data, refresh, open, notify };
  return (
    <div
      className="shell"
      onKeyDown={(e) => {
        if (e.key === "Escape" && menu) {
          toggle(false);
          document.querySelector<HTMLButtonElement>(".menu")?.focus();
        }
      }}
    >
      <aside className={menu ? "expanded" : ""}>
        <div className="brand">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d="M16 2 30 27H2Z" stroke="#125acf" strokeWidth="3" fill="none" />
            <path d="M8 26 16 13 24 26Z" fill="#166956" />
          </svg>
          AI Avalon <em>Lab</em>
        </div>
        <nav>
          {Object.entries(pages).map(([key, [text, icon]], i) => (
            <div key={key}>
              {i === 0 || i === 3 || i === 10 ? (
                <small>
                  {
                    [l("Workspace", "工作区"), "", "", l("Analysis", "研究分析"), "", "", "", "", "", "", l("Library", "配置库")][
                      i
                    ]
                  }
                </small>
              ) : null}
              <button
                aria-current={page === key ? "page" : undefined}
                onClick={() => {
                  location.hash = key;
                  toggle(false);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={icon} />
                </svg>
                {t(text)}
              </button>
            </div>
          ))}
        </nav>
        <small className="local">● 127.0.0.1　/　LOCAL</small>
      </aside>
      <div className="desk">
        <header className="bar">
          <div className="row">
            <button
              className="menu"
              aria-label={l("Menu", "菜单")}
              aria-expanded={menu}
              onClick={() => toggle(!menu)}
            >
              ☰
            </button>
            <span className="crumb">
              <a href="#dashboard">Avalon Lab</a> /
            </span>{" "}
            {run && (
              <>
                <a href="#runs">{t("Runs")}</a> /{" "}
              </>
            )}
            {title}
          </div>
          <button
            className="language"
            onClick={() => {
              setLanguage(lang === "zh" ? "en" : "zh");
              choose(language);
            }}
          >
            {lang === "zh" ? "English" : "中文"}
          </button>
        </header>
        <main tabIndex={-1}>
          {error && (
            <div role="alert">
              {error} <button onClick={refresh}>{t("Retry")}</button>
            </div>
          )}
          {data?.issues.map((v, i) => (
            <div role="alert" key={i}>
              {l(v, "本地预设文件无效，请检查 " + v.split(":")[0])}
            </div>
          ))}
          {data && actions ? (
            <>
              {page === "dashboard" && <Dashboard {...actions} />}
              {page === "experiment-setup" && (
                <Setup
                  {...actions}
                  initial={initial ?? data.catalog.experiments[0]!}
                  resumed={draft}
                  remember={remember}
                  keep={keep}
                />
              )}
              {page === "runs" &&
                (run ? (
                  <RunPage key={id} id={run} tab={tab ?? "monitor"} game={game} data={data} />
                ) : (
                  <RunList />
                ))}
              {page==="experience-libraries"&&<Books key={id} id={id} data={data}/>}
              {page==="learning-jobs"&&<Jobs key={id} id={id} data={data}/>}
              {page==="game-library"&&<GameLibrary id={id} notify={notify}/>}
              {(page==="replay-datasets"||page==="decision-replay")&&<Replay key={hash} data={data} page={page} id={id} tab={tab} notify={notify}/>}
              {page === "compare" && <Compare data={data} />}
              {page === "usage" && <Usage />}
              {page === "presets" && <LibraryPage key={category} {...actions} kind={category} />}
            </>
          ) : (
            !error && t("Loading…")
          )}
        </main>
      </div>
      {notice && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
