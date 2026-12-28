"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import { useLocale, useMessages } from "@/i18n/useMessages";
import { GAME_REVIEWS_CHANGED_EVENT } from "@/lib/credits/events";
import type { LearningStage } from "@/lib/reviews";

type Game = {
  id: string;
  source: "platform" | "user";
  previous: string | null;
  endedAt: string;
  stage: LearningStage;
  detailedCalls: number | null;
  unavailable?: "MODEL" | "DATA";
  provider?: string;
  model?: string;
  endpoint?: string;
  unknown?: boolean;
};
type Preview = { games: Game[]; remaining: number; enabled: boolean };
type Props = { ids: string[]; label: string; onChange?: () => void; disabled?: boolean };

async function post(url: string, body: object) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.code);
  return data;
}

export function ManualLearning({ ids, label, onChange, disabled }: Props) {
  const m = useMessages().experience,
    locale = useLocale();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [methods, setMethods] = useState<Record<string, "public" | "detailed">>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef("");
  const alive = useRef(0);
  useEffect(
    () => () => {
      alive.current++;
    },
    [],
  );
  const games = preview?.games ?? [];
  const again = (g: Game) => ["complete", "partial", "failed", "expired"].includes(g.stage);
  const calls = (g: Game) => (methods[g.id] === "detailed" ? g.detailedCalls! : 1);
  const platform = games.filter((g) => g.source === "platform");
  const over = !!preview && platform.reduce((n, g) => n + calls(g), 0) > preview.remaining;
  const blocked = games.some(
    (g) =>
      g.unavailable ||
      ["queued", "reviewing", "curating"].includes(g.stage) ||
      (g.source === "user" && !keys[g.id]?.trim()),
  );

  function failure(e: unknown) {
    const code = e instanceof Error ? e.message : "";
    setError(
      code === "BUDGET" || code === "PAUSED" || code === "RATE"
        ? m[code]
        : ["MISSING", "CONFLICT"].includes(code)
          ? m.changedGame
          : m.error,
    );
  }
  async function show() {
    const generation = ++alive.current;
    setOpen(true);
    setPreview(undefined);
    setError("");
    setDone(false);
    setKeys({});
    requestId.current = crypto.randomUUID();
    try {
      const result: Preview = await post("/api/experience/learning/preview", { ids });
      if (generation !== alive.current) return;
      setMethods(
        Object.fromEntries(result.games.map((g) => [g.id, g.detailedCalls ? "detailed" : "public"])),
      );
      setPreview(result);
    } catch (e) {
      if (generation === alive.current) failure(e);
    }
  }
  async function submit() {
    if (!preview || busy || blocked || over || !preview.enabled) return;
    if (games.some(again) && !window.confirm(m.confirmAgain)) return;
    const generation = alive.current;
    setBusy(true);
    setError("");
    try {
      const result = await post("/api/experience/learning/start", {
        confirm: true,
        requestId: requestId.current,
        locale,
        items: games.map((g) => ({
          id: g.id,
          source: g.source,
          previous: g.previous,
          method: methods[g.id],
          again: again(g),
        })),
      });
      if (generation !== alive.current) return;
      setDone(true);
      setKeys({});
      // Only this explicit interaction owns the keys. Closing cancels subsequent batches.
      for (const job of result.jobs) {
        if (job.source !== "user" || result.duplicate) continue;
        for (let i = 0; i < 10 && generation === alive.current; i++) {
          const next = await post("/api/game-sessions/" + job.id + "/learning/continue", {
            confirm: true,
            runId: job.runId,
            apiKey: keys[job.id],
          });
          if (!next.more) break;
        }
      }
    } catch (e) {
      failure(e);
    } finally {
      setBusy(false);
      setKeys({});
      onChange?.();
      window.dispatchEvent(new Event(GAME_REVIEWS_CHANGED_EVENT));
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (value) void show();
        else {
          alive.current++;
          setKeys({});
          setOpen(false);
          if (busy) onChange?.();
        }
      }}
    >
      <Dialog.Trigger className="ui-button" disabled={disabled || !ids.length || busy}>
        <BookOpen size={16} />
        {label}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-veil fixed inset-0 z-40 bg-scrim" />
        <Dialog.Content className="ui-panel fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto p-5 text-sm text-vellum">
          <Dialog.Title className="font-display text-xl text-brass">{m.confirmLearning}</Dialog.Title>
          <Dialog.Description>{done ? m.submitted : m.free}</Dialog.Description>
          {!preview && !error && <p role="status">{m.getInfo}</p>}
          {preview && (
            <>
              <p>
                {m.gameCount} · {games.length}
              </p>
              {!done && <p className="text-muted">{m.explain}</p>}
              {games.map((g) => (
                <div key={g.id} className="space-y-2 border-t border-ink-line pt-3">
                  <Link className="text-brass underline" href={"/reviews/" + g.id}>
                    {new Date(g.endedAt).toLocaleString(locale)} · {g.id.slice(0, 8)}
                  </Link>
                  {!done && (
                    <>
                      <p className="break-all">
                        {g.source === "platform"
                          ? m.usingPlatform
                          : [m.byok, g.provider, g.model, g.endpoint].filter(Boolean).join(" · ")}
                      </p>
                      {g.unavailable ? (
                        <p role="alert">{m[g.unavailable]}</p>
                      ) : ["queued", "reviewing", "curating"].includes(g.stage) ? (
                        <p>{m[g.stage]}</p>
                      ) : (
                        <>
                          <select
                            aria-label={label + " " + g.id.slice(0, 8)}
                            className="ui-input w-full rounded-lg px-3 py-2"
                            value={methods[g.id]}
                            disabled={busy}
                            onChange={(e) =>
                              setMethods({ ...methods, [g.id]: e.target.value as "public" | "detailed" })
                            }
                          >
                            {g.detailedCalls && (
                              <option value="detailed">
                                {m.detailed} · {g.detailedCalls}
                              </option>
                            )}
                            <option value="public">{m.public} · 1</option>
                          </select>
                          {g.unknown && <p className="text-mordred">{m.unknown}</p>}
                          {g.source === "user" && (
                            <label className="block space-y-2">
                              <span className="block text-brass">{m.byokNotice}</span>
                              <span className="block">{m.key}</span>
                              <input
                                autoComplete="off"
                                type="password"
                                className="ui-input w-full rounded-lg p-2"
                                value={keys[g.id] ?? ""}
                                onChange={(e) => setKeys({ ...keys, [g.id]: e.target.value })}
                              />
                            </label>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              ))}
              {!done && (
                <>
                  <p>
                    {m.expected} · {games.reduce((n, g) => n + calls(g), 0)}
                  </p>
                  {!!platform.length && (
                    <p>
                      {m.learningRemaining} · {preview.remaining}
                    </p>
                  )}
                  {over && <p role="alert">{m.BUDGET}</p>}
                  {!preview.enabled && <p role="alert">{m.PAUSED}</p>}
                </>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-mordred">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close className="ui-button">{m.close}</Dialog.Close>
            {!done && (
              <button
                className="ui-button ui-button-primary"
                disabled={!preview?.enabled || busy || blocked || over}
                onClick={submit}
              >
                {m.confirmLearning}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
