import { useState } from "react";
import type { impact } from "../server/lifecycle";
import { l } from "./i18n";
import { api, errorText } from "./shared";
import { wake } from "./ui";

export function DeleteRun({ id, keep = false }: { id: string; keep?: boolean }) {
  const [busy, set] = useState(false);
  const title = keep
    ? l("Delete run, keep games", "删除运行并保留归档")
    : l("Permanently delete run", "永久删除关联运行");
  async function remove() {
    set(true);
    try {
      const path = "runs/" + id + "/deletion",
        info = await api<ReturnType<typeof impact>>(path);
      const packages = info.packages
        .map(
          (p) =>
            p.exportId +
            (p.runIds.includes(",") ? l(" · shared package ", " · 跨运行研究包 ") + p.runIds : ""),
        )
        .join("\n");
      if (
        !confirm(
          [
            title + " · " + id,
            l("Games / library / archived / evaluations", "对局 / 已收录 / 独立归档 / 评价") +
              "  " +
              [info.games, info.library, info.archived, info.evaluations].join(" / "),
            l("Independent replay datasets retained", "保留的独立回放数据集") + " · " + info.replayDatasets,
            l("Research exports", "研究导出") + " · " + info.packages.length,
            packages,
            keep
              ? l(
                  "Archive valid games. Run records and recalculation will be lost. Existing export files stay on disk.",
                  "保留有效对局。运行记录和复算能力将丢失，已导出文件保留在磁盘。",
                )
              : l(
                  "All games, evaluations, private data and listed packages, including shared packages, will be deleted.",
                  "将删除本次运行全部对局、评价、私人记录和列出的研究包，包括跨运行研究包。",
                ),
          ].join("\n"),
        )
      )
        return;
      if (
        !confirm(
          l(
            "This cannot be undone. Confirm deletion of the entire run?",
            "此操作无法撤销。确认删除整个运行？",
          ) +
            "\n" +
            id,
        )
      )
        return;
      const r = await api<{ cleanupPending: number }>(path, "POST", {
        runId: id,
        keep,
        confirmation: info.confirmation,
      });
      if (r.cleanupPending)
        alert(
          l(
            "File cleanup pending. Check export permissions and restart Lab.",
            "部分文件尚未清理，请检查导出目录权限并重启 Lab。",
          ),
        );
      location.hash = keep ? "game-library" : "runs";
      wake();
    } catch (e) {
      alert(errorText(e));
    } finally {
      set(false);
    }
  }
  return (
    <button disabled={busy} className="danger" onClick={remove}>
      {title}
    </button>
  );
}
