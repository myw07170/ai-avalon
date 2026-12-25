/** 中英文提示词分别存放在 JSON 中。此处只处理模板变量和格式。 */
import enCopy from "@/data/avalon-prompt-copy.en.json";
import zhCopy from "@/data/avalon-prompt-copy.zh.json";
import type { Locale } from "@/i18n/locale";
import { plural } from "@/i18n/plural";
import { toDisplaySeatNumber } from "../seat-number";
import type { PlayerId, Role } from "../game/types";

type LocaleContent = typeof zhCopy & {
  seatList: { many?: string };
  situation: { rejectedOnce?: string };
};

export type SectionKey = keyof LocaleContent["titles"];

function text(copy: string | readonly string[]): string {
  return typeof copy === "string" ? copy : copy.join("");
}

function fill(
  copy: string | readonly string[],
  values: Record<string, string | number | boolean>,
): string {
  // The callback sees only the template. Interpolated player text is never read as a template.
  return text(copy).replace(/\{\{([^{}]+)\}\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) throw new Error(`Missing Avalon prompt variable ${placeholder}`);
    return String(value);
  });
}

function createPromptCopy(c: LocaleContent) {
  const { setup, identity, knowledge, persona, situation, history, speeches, perspective, decision, output, mock } = c;
  const { team, speech, speakOrder, vote, mission, assassination } = decision;
  const rules = c.rules.join("\n");

  return {
    titles: c.titles,
    reflection: c.reflection,
    memory: {
      ...c.memory,
      update: (roles: string[]) => fill(c.memory.update, { roles: roles.join(", ") }),
    },
    header: (title: string) => fill(c.header, { title }),
    ref: (title: string) => fill(c.ref, { title }),
    seat: (id: PlayerId) => fill(c.seat, { seat: toDisplaySeatNumber(id) }),
    seatList: (ids: readonly PlayerId[]) => {
      if (ids.length === 0) return c.seatList.empty;
      const template = ids.length === 1 ? c.seatList.one : c.seatList.many ?? c.seatList.one;
      return fill(template, { seats: ids.map(toDisplaySeatNumber).join(c.seatList.separator) });
    },
    nth: (missionIndex: number) => fill(c.nth, { missionNumber: missionIndex + 1 }),
    selfMark: (seatText: string) => fill(c.selfMark, { seatText }),
    good: c.good,
    evil: c.evil,
    phase: c.phase,
    roleGuide: (role: Role) => c.roles[role].guide,
    publicSpeechRules: c.publicSpeechRules.join("\n"),
    rules: (maxRejects: number) => fill(rules, { maxRejects }),

    setup: {
      abilitiesTitle: setup.abilitiesTitle,
      split: (playerCount: number, good: number, evil: number) => fill(setup.split, { playerCount, good, evil }),
      compositionItem: (label: string, count: number) => fill(setup.compositionItem, { label, count }),
      composition: (items: readonly string[]) => fill(setup.composition, { items: items.join(setup.compositionSeparator) }),
      abilityLine: (label: string, team: string, ability: string) => fill(setup.abilityLine, { label, team, ability }),
      missionItem: (nth: string, teamSize: number, failsRequired: number) => {
        const extraFails = failsRequired > 1 ? fill(setup.extraFails, { failsRequired }) : "";
        return fill(setup.missionItem, { nth, teamSize }) + extraFails;
      },
      missions: (items: readonly string[]) => fill(setup.missions, { items: items.join(setup.missionsSeparator) }),
      rejectLimit: (maxRejects: number) => fill(setup.rejectLimit, { maxRejects }),
    },

    identity: {
      ...identity,
      line: (seatText: string, name: string | null, roleLabel: string, team: string) =>
        name === null
          ? fill(identity.lineWithoutName, { seatText, roleLabel, team })
          : fill(identity.line, { seatText, name, roleLabel, team }),
      ability: (ability: string) => fill(identity.ability, { ability }),
    },
    knowledge: {
      ...knowledge,
      isEvil: (seatText: string) => fill(knowledge.isEvil, { seatText }),
      merlinOrMorgana: (a: string, b: string, merlin: string, morgana: string) =>
        fill(knowledge.merlinOrMorgana, { a, b, merlin, morgana }),
    },
    persona: {
      stayInCharacter: persona.stayInCharacter,
      name: (name: string) => fill(persona.name, { name }),
      traits: (traits: readonly string[]) => fill(persona.traits, { traits: traits.join(persona.traitsSeparator) }),
      speechStyle: (style: string) => fill(persona.speechStyle, { style }),
      reasoningStyle: (style: string) => fill(persona.reasoningStyle, { style }),
      speechLengthHabit: (habit: string) => fill(persona.speechLengthHabit, { habit }),
      pressureStyle: (style: string) => fill(persona.pressureStyle, { style }),
      mistakePattern: (pattern: string) => fill(persona.mistakePattern, { pattern }),
    },
    situation: {
      phase: (phaseLabel: string, nth: string, total: number) => fill(situation.phase, { phaseLabel, nth, total }),
      score: (good: number, evil: number) => fill(situation.score, { good, evil }),
      leader: (seatText: string, rejectCount: number, maxRejects: number) => {
        const times = fill(situation.rejectedTimes, { rejectCount });
        const rejections = plural(rejectCount, situation.rejectedOnce ?? times, times);
        return fill(situation.leader, { seatText, rejections, maxRejects });
      },
      missionShape: (teamSize: number, failsRequired: number) => {
        const pluralSuffix = failsRequired > 1 ? c.failCardPluralSuffix : "";
        return fill(situation.missionShape, { teamSize, failsRequired, pluralSuffix });
      },
      proposedTeam: (list: string) => fill(situation.proposedTeam, { list }),
      speakingOrder: (list: string) => fill(situation.speakingOrder, { list }),
    },
    compactHistory: {
      ...c.compactHistory,
      mission: (id: string, leader: number, team: string, fails: number, succeeded: boolean) =>
        fill(c.compactHistory.mission, { id, leader, team, fails,
          result: succeeded ? history.missionSucceeded : history.missionFailed }),
      proposal: (id: string, leader: number, team: string, result: string) =>
        fill(c.compactHistory.proposal, { id, leader, team, result }),
      votes: (approved: boolean, yes: string, no: string) =>
        fill(c.compactHistory.votes, { yes, no, result: approved ? history.proposalApproved : history.proposalRejected }),
    },
    history: {
      missionsEmpty: history.missionsEmpty,
      missionsTitle: history.missionsTitle,
      proposalsEmpty: history.proposalsEmpty,
      proposalsTitle: history.proposalsTitle,
      missionLine: (nth: string, leader: string, team: string, failCount: number, succeeded: boolean) =>
        fill(history.missionLine, {
          nth,
          leader,
          team,
          failCount,
          pluralSuffix: plural(failCount, "", c.failCardPluralSuffix),
          result: succeeded ? history.missionSucceeded : history.missionFailed,
        }),
      proposalHead: (nth: string, attempt: number, leader: string, team: string) =>
        fill(history.proposalHead, { nth, attempt, leader, team }),
      proposalForced: (head: string) => fill(history.proposalForced, { head }),
      proposalResult: (head: string, approved: boolean, yes: string, no: string) =>
        fill(history.proposalResult, { head, yes, no, result: approved ? history.proposalApproved : history.proposalRejected }),
    },
    speeches: {
      empty: speeches.empty,
      attempt: (attempt: number) => fill(speeches.attempt, { attempt }),
      line: (round: string, attempt: string, phaseLabel: string, who: string, content: string) => {
        const context = [round, attempt, phaseLabel].filter((part) => part !== "").join(speeches.contextSeparator);
        return fill(speeches.line, { context, who, content });
      },
    },
    perspective: {
      ...perspective,
      item: (hint: string) => fill(perspective.item, { hint }),
      mentioned: (list: string) => fill(perspective.mentioned, { list }),
      votedAgainst: (list: string) => fill(perspective.votedAgainst, { list }),
      wasOnFailedMission: (nth: number, failCount: number) => {
        const pluralSuffix = plural(failCount, "", c.failCardPluralSuffix);
        return fill(perspective.wasOnFailedMission, { nth, failCount, pluralSuffix });
      },
    },

    merlinIsGood: (merlin: string) => fill(c.merlinIsGood, { merlin }),
    whatMerlinLooksLike: text(c.whatMerlinLooksLike),
    decision: {
      team: {
        ...team,
        lead: (teamSize: number, nth: string) => fill(team.lead, { teamSize, nth }),
        candidates: (list: string) => fill(team.candidates, { list }),
        reviewHistory: (historyRef: string) => fill(team.reviewHistory, { historyRef }),
        statement: text(team.statement),
      },
      speech: { proposal: text(speech.proposal), requirement: text(speech.requirement), freedom: speech.freedom },
      speakOrder: {
        ...speakOrder,
        position: (index: number, total: number) => fill(speakOrder.position, { index, total }),
        spoken: (spoken: string, pending: string) => fill(speakOrder.spoken, { spoken, pending }),
      },
      vote: {
        ...vote,
        lead: (team: string) => fill(vote.lead, { team }),
        reviewHistory: (historyRef: string) => fill(vote.reviewHistory, { historyRef }),
        options: (options: readonly string[]) => fill(vote.options, { options: options.join(decision.optionsSeparator) }),
      },
      mission: {
        ...mission,
        options: (options: readonly string[]) => fill(mission.options, { options: options.join(decision.optionsSeparator) }),
      },
      assassination: {
        lead: (merlin: string) => fill(assassination.lead, { merlin }),
        targets: (rows: string) => fill(assassination.targets, { rows }),
        targetSelf: (seatText: string, merlin: string) => fill(assassination.targetSelf, { seatText, merlin }),
        targetKnownEvil: (seatText: string, merlin: string) => fill(assassination.targetKnownEvil, { seatText, merlin }),
        targetPlain: (seatText: string) => fill(assassination.targetPlain, { seatText }),
      },
    },
    outputExamples: c.outputExamples,
    reasoningLength: c.reasoningLength,
    output: {
      ...output,
      lead: (example: string) => fill(output.lead, { example }),
      forcedSuccess: (value: boolean) => fill(output.forcedSuccess, { value }),
      bannedTargets: (list: string) => fill(output.bannedTargets, { list }),
    },
    retryFeedback: (detail: string, outputRef: string) => fill(c.retryFeedback, { detail, outputRef }),
    noJsonObject: c.noJsonObject,

    mock: {
      topicProposal: mock.topicProposal,
      topicSpeech: mock.topicSpeech,
      text: (name: string | null, seatText: string, nth: string, topic: string, good: number, evil: number, rejectCount: number) =>
        name === null
          ? fill(mock.textWithoutName, { seatText, nth, topic, good, evil, rejectCount })
          : fill(mock.text, { name, seatText, nth, topic, good, evil, rejectCount }),
      reasoningTeam: (playerCount: number, teamSize: number) => fill(mock.reasoningTeam, { playerCount, teamSize }),
      reasoningSpeech: mock.reasoningSpeech,
      reasoningVote: (approve: boolean) => fill(mock.reasoningVote, { vote: approve ? mock.voteApprove : mock.voteReject }),
      reasoningCard: (count: number) => fill(mock.reasoningCard, { count }),
      reasoningStrike: mock.reasoningStrike,
    },
  };
}

export type PromptCopy = ReturnType<typeof createPromptCopy>;

export const PROMPT_COPY: Record<Locale, PromptCopy> = {
  zh: createPromptCopy(zhCopy),
  en: createPromptCopy(enCopy),
};
