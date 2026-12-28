"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronRight, LoaderCircle, Trash2, Trophy } from "lucide-react";
import { useLocale, useMessages } from "@/i18n/useMessages";
import { GAME_REVIEWS_CHANGED_EVENT } from "@/lib/credits/events";
import type { ReviewSummary } from "@/lib/reviews";
import { cn } from "@/lib/utils";
import { ManualLearning } from "./ManualLearning";
import { describeHistoryItem } from "./history-model";

export function ReviewHistory() {
  const { history, experience:m } = useMessages();
  const [checked,setChecked] = useState<string[]>([]);
  const [reviews, setReviews] = useState<ReviewSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<ReviewSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const refresh = () => setAttempt(value => value + 1);
    async function load() {
      try {
        const response = await fetch("/api/game-sessions", { cache: "no-store", signal: request.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json();
        if (!Array.isArray(body?.reviews)) throw new Error("Invalid review list");
        if (!request.signal.aborted) {
          setReviews(body.reviews);
          setFailed(false);
        }
      } catch (error) {
        if (request.signal.aborted) return;
        console.warn("[ReviewHistory] 历史复盘读取失败", error);
        setFailed(true);
      }
    }
    const timer = window.setTimeout(load, 0);
    // The active game may have finished in another tab.
    window.addEventListener("focus", refresh);
    window.addEventListener(GAME_REVIEWS_CHANGED_EVENT, refresh);
    return () => {
      window.clearTimeout(timer);
      request.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener(GAME_REVIEWS_CHANGED_EVENT, refresh);
    };
  }, [attempt]);

  const maxBatch = reviews?.[0]?.learning?.maxBatch ?? 3;
  const pending = reviews?.some(r => ["queued","reviewing","curating"].includes(r.learning?.stage ?? ""));
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => setAttempt(n => n + 1), 6000);
    return () => clearInterval(timer);
  },[pending]);

  async function deleteReview() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/game-sessions/${deleteTarget.id}/review`, { method: "DELETE" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setReviews(list => list?.filter(review => review.id !== deleteTarget.id) ?? null);
      setChecked(ids => ids.filter(id => id !== deleteTarget.id));
      setDeleteTarget(null);
      window.dispatchEvent(new Event(GAME_REVIEWS_CHANGED_EVENT));
    } catch (error) {
      console.warn("[ReviewHistory] 删除复盘失败", error);
      setDeleteError(history.deleteFailed);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      {failed && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-mordred">
          {history.unavailable}
          <button type="button" className="ui-button" onClick={() => {
            setFailed(false);
            setAttempt(value => value + 1);
          }}>{history.retry}</button>
        </div>
      )}
      {!reviews && !failed && (
        <p role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />{history.loading}
        </p>
      )}
      {reviews?.length === 0 && !failed && (
        <p className="ui-panel px-5 py-12 text-center text-sm text-muted">{history.empty}</p>
      )}
      {reviews && reviews.length > 0 && <div className="mb-4 flex flex-wrap items-center gap-3">
        <ManualLearning ids={checked} label={m.learnSelected+" · "+checked.length}
          disabled={deleting || checked.length > maxBatch} onChange={() => setChecked([])}/>
        <span className="text-sm text-muted">{m.manualLimit(maxBatch)}</span>
      </div>}
      {reviews && reviews.length > 0 && (
        <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 sm:gap-5">
          {reviews.map(review => (
            <ReviewCard key={review.id} review={review} disabled={deleting}
              checked={checked.includes(review.id)} full={checked.length >= maxBatch}
              toggle={() => setChecked(ids => ids.includes(review.id) ? ids.filter(id => id !== review.id) : [...ids,review.id])}
              onDelete={() => setDeleteTarget(review)} />
          ))}
        </ol>
      )}
      <DeleteReviewDialog review={deleteTarget} deleting={deleting} error={deleteError}
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={deleteReview}
      />
    </>
  );
}

function ReviewCard({ review, disabled, onDelete, checked, full, toggle }: {
  checked: boolean; full: boolean; toggle: () => void;
  review: ReviewSummary;
  disabled: boolean;
  onDelete: () => void;
}) {
  const msg = useMessages();
  const locale = useLocale();
  const brief = describeHistoryItem(review, msg, locale);
  const m = msg.experience, info = review.learning;
  const stage = info?.stage ?? "unavailable";
  return (
    <li className="relative min-w-0">
      <Link href={`/reviews/${review.id}`} aria-label={brief.ariaLabel}
        className="ui-panel block p-5 transition-colors hover:border-brass focus-visible:border-brass">
        <h2 className={cn("flex items-center gap-2 pr-9 font-display text-xl",
          review.winner === "GOOD" ? "text-loyal" : "text-mordred")}>
          <Trophy className="size-5 shrink-0" aria-hidden />
          {msg.gameOver.winner(msg.team.label[review.winner])}
        </h2>
        <p className="mt-3 flex items-center justify-between gap-2 text-lg font-medium tabular-nums">
          {brief.score}
          <ChevronRight className="size-5 shrink-0 text-brass" aria-hidden />
        </p>
        <p className="mt-1 text-sm text-muted">{brief.playerLine}</p>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-ink-line pt-3 text-xs tabular-nums text-muted">
          <time dateTime={review.endedAt}>{brief.endedAt}</time>
          <span>{brief.meta}</span>
        </div>
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-sm">
        <span className="text-muted">{m[stage]} {info?.unavailable && " · "+m[info.unavailable]}</span>
        {stage === "unlearned" && !info?.unavailable && <label className="flex min-h-10 cursor-pointer items-center gap-2">
          <input type="checkbox" className="size-4 accent-brass" checked={checked} onChange={toggle}
            disabled={disabled || (full && !checked)} aria-label={m.choose+" "+brief.title}/>
          {m.choose}
        </label>}
      </div>
      <button type="button" disabled={disabled} onClick={onDelete}
        aria-label={msg.history.deleteAria(brief.title)} title={msg.history.delete}
        className="absolute top-2.5 right-2 grid size-11 place-items-center bg-transparent text-muted transition-colors hover:bg-ink hover:text-mordred">
        <Trash2 className="size-4" aria-hidden />
      </button>
    </li>
  );
}

function DeleteReviewDialog({
  review,
  deleting,
  error,
  onClose,
  onConfirm,
}: {
  review: ReviewSummary | null;
  deleting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const msg = useMessages();
  const locale = useLocale();
  const brief = review ? describeHistoryItem(review, msg, locale) : null;

  return (
    <Dialog.Root open={review !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-veil fixed inset-0 z-40 bg-scrim " />
        <Dialog.Content
          className={cn(
            "dialog-rise fixed left-1/2 top-1/2 z-50 w-[min(24rem,calc(100vw-1rem))]",
            "-translate-x-1/2 -translate-y-1/2",
            "rounded-lg border border-ink-line ui-surface p-5 ui-elevation outline-none",
          )}
        >
          <Dialog.Title className="font-display text-xl tracking-[var(--track-1)] text-vellum">
            {msg.history.deleteTitle}
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm leading-relaxed text-muted">
            {brief ? msg.history.deleteDescription(brief.title) : msg.history.deleteDescription("")} {msg.experience.removeNote}
          </Dialog.Description>

          {error && (
            <p role="alert" className="mt-3 text-xs leading-relaxed text-mordred">
              {error}
            </p>
          )}

          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={deleting}
                className="min-h-11 rounded-lg border border-ink-line px-4 text-sm text-muted transition-colors hover:border-muted hover:text-vellum disabled:cursor-not-allowed"
              >
                {msg.history.deleteCancel}
              </button>
            </Dialog.Close>
            <button
              type="button"
              disabled={deleting}
              onClick={onConfirm}
              className="min-h-11 rounded-lg border border-mordred px-4 text-sm text-mordred transition-colors hover:bg-mordred-fill hover:text-vellum disabled:cursor-not-allowed"
            >
              {deleting ? msg.history.deleting : msg.history.deleteConfirm}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
