import { useState } from "react";
import type { Harness } from "../core/presets";
import { Check, Num, Select } from "./shared";
import { actions, optionalModules, overflowOptions, promptDefaults } from "./prompt-defaults";
import { l, label } from "./i18n";

export function moduleLabel(key: string) {
  const names: Record<string, string> = {
    facts: l("Quests and votes", "任务与票型"),
    speeches: l("Public speech", "公开发言"),
    persona: l("Persona", "人设"),
    perspective: l("Perspective", "个人视角"),
    memory: l("Private memory", "私人记忆"),
    reflection: l("Reflection", "反思"),
    experience: l("Experience", "经验"),
    rules: l("Rules", "固定规则"),
    setup: l("Setup", "本局配置"),
    identity: l("Identity", "本人身份"),
    knowledge: l("Knowledge", "身份知识"),
    situation: l("Situation", "局势"),
    decision: l("Action instructions", "动作指令"),
    output: l("Output contract", "输出协议"),
  };
  return names[key] ?? label(key);
}
export function PromptEditor({ h, change }: { h: Harness; change: (h: Harness) => void }) {
  const [kind, select] = useState<(typeof actions)[number]>("TEAM_PROPOSAL");
  const defaults = promptDefaults();
  const value = h.prompt ?? defaults;
  const policies = value.actionPolicies ?? defaults.actionPolicies;
  const current = policies[kind];
  const update = (p: Partial<typeof value>) => change({ ...h, prompt: { ...value, ...p } });
  const set = (p: Partial<typeof current>) =>
    update({ actionPolicies: { ...policies, [kind]: { ...current, ...p } } });
  return (
    <section className="grid promptEditor">
      <h3>{l("Prompt settings", "提示词设置")}</h3>
      <div className="grid two">
        <Select
          label={l("Prompt expression", "表达策略")}
          value={value.expression}
          onChange={(v) => update({ expression: v as typeof value.expression })}
        >
          <option value="standard">standard</option>
          <option value="compact">compact</option>
        </Select>
        <Select
          label={l("Context strategy", "上下文策略")}
          value={value.contextStrategy}
          onChange={(v) => update({ contextStrategy: v as typeof value.contextStrategy })}
        >
          <option value="standard">standard</option>
          <option value="action_aware">action_aware</option>
        </Select>
      </div>
      {value.contextStrategy === "action_aware" && (
        <>
          <div className="tabs">
            {actions.map((k) => (
              <button key={k} aria-pressed={k === kind} onClick={() => select(k)}>
                {label(k)}
              </button>
            ))}
          </div>
          <p>
            {l(
              "Rules, private role knowledge, situation, legal actions and output constraints always stay, even over budget.",
              "规则、身份知识、局势、合法动作与输出约束始终保留，必要时允许超限。",
            )}
          </p>
          <div className="grid three">
            <Num
              label={l("Target tokens", "目标 Token")}
              value={current.targetTokens}
              max={262144}
              onChange={(targetTokens) => set({ targetTokens })}
            />
            <Num
              label={l("Recent proposals", "原文提议数")}
              value={current.history.windowSize}
              min={0}
              max={100}
              onChange={(windowSize) => set({ history: { ...current.history, windowSize } })}
            />
            <Num
              label={l("Excerpt chars", "摘录码点")}
              value={current.history.maxExcerptChars}
              min={0}
              max={16000}
              onChange={(maxExcerptChars) => set({ history: { ...current.history, maxExcerptChars } })}
            />
          </div>
          <small>
            {l(
              "o200k_base estimates. Higher priority survives longer. Base harness limits still apply.",
              "按 o200k_base 估算，优先级越高越晚裁剪。仍受基础 Harness 设置限制。",
            )}
          </small>
          {optionalModules.map((k) => {
            const rule = current.modules[k] ?? defaults.actionPolicies[kind].modules[k];
            const patch = (p: Partial<typeof rule>) =>
              set({ modules: { ...current.modules, [k]: { ...rule, ...p } } });
            const inactive =
              (k === "experience" && !h.experience.use) ||
              (k === "persona" && !h.context.includePersona) ||
              (k === "perspective" && !h.context.includePerspective) ||
              (k === "memory" && h.memory.strategy === "none") ||
              (k === "reflection" && h.memory.reflection !== "social_v1");
            return (
              <div className="promptRule" key={k}>
                {inactive ? (
                  <small>
                    {moduleLabel(k)} · {l("Disabled by Harness", "基础配置已关闭")}
                  </small>
                ) : (
                  <Check
                    label={moduleLabel(k)}
                    value={rule.enabled}
                    onChange={(enabled) => patch({ enabled })}
                  />
                )}
                {rule.enabled && !inactive && (
                  <div className="grid three">
                    <Num
                      label={l("Token limit", "Token 上限")}
                      max={262144}
                      value={rule.maxTokens}
                      onChange={(maxTokens) => patch({ maxTokens })}
                    />
                    <Num
                      label={l("Priority", "优先级")}
                      min={0}
                      max={100}
                      value={rule.priority}
                      onChange={(priority) => patch({ priority })}
                    />
                    <Select
                      label={l("Overflow", "超限处理")}
                      value={rule.overflow}
                      onChange={(v) => patch({ overflow: v as typeof rule.overflow })}
                    >
                      {overflowOptions(k).map((v) => (
                        <option key={v} value={v}>
                          {v === "excerpt"
                            ? l("Excerpt first", "优先摘录")
                            : v === "drop_oldest"
                              ? l("Oldest first", "先移除旧记录")
                              : l("Drop module", "移除模块")}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
              </div>
            );
          })}
          <div className="row">
            <button onClick={() => set(defaults.actionPolicies[kind])}>
              {l("Reset action", "恢复当前动作")}
            </button>
            <button onClick={() => update({ actionPolicies: defaults.actionPolicies })}>
              {l("Reset all actions", "恢复全部动作")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
