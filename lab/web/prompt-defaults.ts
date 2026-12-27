// Plain data shared with the isolated editor. No server or tokenizer imports.
export const actions = ["TEAM_PROPOSAL", "SPEECH", "VOTE", "MISSION_CARD", "ASSASSINATION"] as const;
export const optionalModules = [
  "facts",
  "speeches",
  "persona",
  "perspective",
  "memory",
  "reflection",
  "experience",
] as const;
export type OptionalModule = (typeof optionalModules)[number];
export const overflowOptions = (key: OptionalModule) =>
  key === "speeches"
    ? (["excerpt", "drop_oldest", "drop_module"] as const)
    : key === "memory" || key === "facts"
      ? (["drop_oldest", "drop_module"] as const)
      : (["drop_module"] as const);
export const promptVersion = 1;
export const tokenizer = "o200k_base/gpt-tokenizer@3.4.0";
function policy(
  targetTokens: number,
  windowSize: number,
  maxExcerptChars: number,
  priorities: number[],
  shares: number[],
) {
  return {
    targetTokens,
    history: { windowSize, maxExcerptChars },
    modules: Object.fromEntries(
      optionalModules.map((k, i) => [
        k,
        {
          enabled: priorities[i]! > 0,
          maxTokens: Math.ceil((targetTokens * shares[i]!) / 100),
          priority: priorities[i]!,
          overflow: overflowOptions(k)[0],
        },
      ]),
    ) as Record<
      OptionalModule,
      {
        enabled: boolean;
        maxTokens: number;
        priority: number;
        overflow: "excerpt" | "drop_oldest" | "drop_module";
      }
    >,
  };
}
export function promptDefaults() {
  return {
    version: promptVersion as typeof promptVersion,
    tokenizer: tokenizer as typeof tokenizer,
    expression: "standard" as const,
    contextStrategy: "standard" as const,
    actionPolicies: {
      TEAM_PROPOSAL: policy(4500, 2, 48, [100, 65, 40, 60, 90, 75, 30], [30, 32, 10, 10, 27, 16, 10]),
      SPEECH: policy(5500, 3, 64, [80, 100, 95, 65, 90, 85, 30], [22, 42, 10, 10, 26, 14, 10]),
      VOTE: policy(3200, 1, 40, [100, 80, 0, 55, 90, 70, 30], [28, 25, 10, 10, 25, 20, 10]),
      MISSION_CARD: policy(1800, 0, 0, [0, 0, 0, 0, 95, 60, 40], [20, 10, 15, 10, 20, 22, 12]),
      ASSASSINATION: policy(5500, 2, 64, [100, 95, 0, 60, 98, 80, 30], [28, 42, 10, 10, 28, 14, 10]),
    },
  };
}
