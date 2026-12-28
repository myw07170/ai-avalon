/**
 * 英文文案目录。
 *
 * 【`: Messages` 这个标注是整套 i18n 的主探测器】漏译在这里不是"运行期回退成
 * 键名"，而是 `pnpm typecheck` 直接失败。别把它改成 `satisfies` —— satisfies
 * 会允许多出来的键，而多出来的键意味着 zh 那边删过东西没同步。
 *
 * 【翻的是意思不是词】几条值得说明的取舍：
 * - 用阿瓦隆通行的英文术语（Leader / Approve / Reject / fail card），
 *   玩过实体版的人应该一眼认得出来。
 * - 句子顺序不必与中文一致。`table.progress` 在中文里是「已投 3 / 7」，
 *   英文里量词后置读着才顺，所以那个函数在这里把参数换了个位置——
 *   **这正是"文案是函数"而不是 ICU 字符串的好处**。
 * - 单复数走 `plural()`。中文只有一个复数类别，所以 zh 那份看不到它。
 */
import { plural } from "./plural";
import type { Messages } from "./messages.zh";
import { ROLE_TEXT } from "./roles";
import type { Phase, Role } from "@/lib/game/types";
import { toDisplaySeatNumber } from "@/lib/seat-number";

const R = ROLE_TEXT.en;

const roleLabel = (role: Role | undefined): string => (role ? R[role].label : "?");

const PHASE: Record<Phase, string> = {
  SETUP: "Setup",
  ROLE_REVEAL: "Roles",
  TEAM_BUILDING: "Team Building",
  PROPOSAL_DISCUSSION: "Proposal Talk",
  TEAM_VOTE: "Team Vote",
  MISSION_EXECUTION: "Mission",
  MISSION_RESULT: "Mission Result",
  ASSASSINATION: "Assassination",
  GAME_OVER: "Game Over",
};

const SKIP_LABEL = "Say nothing";
const SILENT = "(said nothing)";

/** 「2 fail cards」/「1 fail card」。四处用到，提出来免得各写各的 */
const failCards = (n: number) => plural(n, "1 fail card", `${n} fail cards`);

export const en: Messages = {
  experience: {
    title: "Experience library",
    teach: "Teach AI",
    intro: "All personas share these strategies. Changes apply next game.",
    GENERAL: "General",
    GOOD: "Good",
    EVIL: "Evil",
    roles: "Roles",
    teams: "Teams",
    category: "Category",
    strategy: "Strategy",
    name: "Title",
    when: "When to use",
    action: "Actions",
    conditions: "Require all selected conditions",
    source: "Source",
    AI: "Learned",
    USER: "Taught",
    mode: "Usage",
    AUTO: "Automatic",
    DISABLED: "Disabled",
    REQUIRED: "Always include",
    pin: "Always include ignores actions and conditions. Each role has room for 4 hints and 900 characters.",
    protection: "Protection",
    locked: "Locked",
    open: "Editable by AI",
    lock: "Lock entry",
    unlock: "Unlock",
    edit: "Edit",
    save: "Save",
    cancel: "Cancel",
    back: "Back to list",
    delete: "Delete",
    reset: "Reset category",
    all: "Reset all",
    confirm: "Delete these entries permanently?",
    protected: "Locked entries are included. Delete them too?",
    empty: "Learn from a past game or teach the first strategy yourself.",
    none: "No matching entries",
    hint: "Describe a reusable tactic. Leave out names, seat numbers and personal information.",
    loading: "Loading experience…",
    reload: "Reload",
    INVALID: "Check the text and actions. Leave out names, seat numbers and system instructions.",
    CONFLICT: "The library changed. Reload and review your edits.",
    FULL: "Category full. Remove or combine another entry first.",
    REQUIRED_LIMIT: "Always-included hints exceed the limit. Shorten one or use Automatic.",
    remaining: "Remaining entries / characters (negative means over limit)",
    error: "Could not sync. Try again.",
    created: "Created",
    revised: "Updated",
    eligible: "Eligible",
    injected: "Shown",
    used: "Reported use",
    SUPPORTED: "Support",
    COUNTEREXAMPLE: "Counterexample",
    UNKNOWN: "Unclear",
    feedback: "Recent feedback",
    FIRST: "First mission",
    LATE: "Mission four or later",
    MATCH_POINT: "Match point",
    BEHIND: "Behind",
    REJECTED: "After rejection",
    LAST_CHANCE: "Final proposal",
    LAST_FAILED: "Last mission failed",
    LAST_PASSED: "Last mission passed",
    DOUBLE_FAIL: "Two fails required",
    ON_TEAM: "On team",
    OFF_TEAM: "Off team",
    ASSASSINATION: "Assassination",
    learnGame: "Learn from this game",
    learnHistory: "Learn from past games",
    learnSelected: "Learn from selected games",
    choose: "Select game",
    confirmLearning: "Confirm learning",
    learnAgain: "Learn again",
    confirmAgain: "This may incur additional model charges. Previously learned games can only add new strategies. Learn again?",
    gameCount: "Source games",
    expected: "Estimated model calls",
    learningRemaining: "Platform learning calls left today",
    free: "Learning uses no game credits and leaves your game balance unchanged.",
    byok: "Original personal model",
    byokNotice: "Records go to the original provider below, which may charge you. If you close this page, re-enter your key to continue.",
    usingPlatform: "Platform model",
    detailed: "Detailed Learning",
    public: "Public Replay Learning",
    explain: "Detailed learning reviews individual AI decisions and curates the library. Public replay only adds strategies from public events and final revelations.",
    unlearned: "Not learned",
    queued: "Queued",
    unavailable: "Unavailable",
    MODEL: "Original model or endpoint cannot be verified",
    DATA: "Insufficient verified replay data",
    BUDGET: "Daily learning budget exceeded. Select fewer games or try tomorrow.",
    PAUSED: "Learning is paused",
    RATE: "Too many requests. Try again shortly.",
    changedGame: "Game or learning status changed. Refresh to review.",
    counter: "Counterexample",
    past: "Previous learning reports",
    close: "Close",
    submitted: "Submitted. Open the source review for progress.",
    CONTEXT_LIMIT: "Replay exceeds the model input limit",
    INVALID_OUTPUT: "Response failed format or content checks",
    INVALID_JSON: "Could not parse the model’s JSON response",
    INVALID_FORMAT: "Invalid response fields, types or lengths",
    INVALID_ENUM: "The model used an unsupported option",
    INVALID_SCOPE: "The response referenced an unavailable hint, role category or operation",
    PRIVACY: "Content may include identifying details, quoted speech or unsafe instructions",
    LEARNING_INTERNAL: "Internal learning service error",
    rejectedFindings: n => `Skipped ${n} invalid ${n === 1 ? "item" : "items"}`,
    firstPass: "First attempt",
    secondPass: "Retry",
    curationStep: "Curation",
    PROVIDER_TIMEOUT: "Model request timed out",
    PROVIDER_REJECTED: "Provider rejected the request. Check the original model and key.",
    PROVIDER_UNAVAILABLE: "Provider temporarily unavailable",
    CONFIG_MISSING: "Model settings unavailable",
    failedStep: "Step failed",
    getInfo: "Checking eligibility…",
    manualLimit: n => n === 1 ? "One game per batch" : `Up to ${n} games per batch`,
    pendingKey: "Waiting for the original model key",
    legacy: "Previous learning did not finish. Confirm to start a new run.",
    learning: "Lessons from this game",
    reviewing: "Reviewing decisions",
    curating: "Curating experience",
    partial: "Partially complete. Only additions and evidence were allowed.",
    complete: "Learning complete",
    failed: "Learning failed. Your library is unchanged.",
    expired: "Learning expired",
    emptyResult: "No strategy changes this game",
    ADD: "Added",
    REINFORCE: "Reinforced",
    REVISE: "Revised",
    MERGE: "Merged",
    WEAKEN: "Weakened",
    REMOVE: "Removed",
    changed: "Changed since",
    removed: "No longer in library",
    skip: "Skipped",
    capacity: "Category or required budget reached",
    cost: "Post-game learning calls your original model only after you confirm.",
    charged: "Your provider may charge for these calls.",
    resume: "Continue learning",
    key: "Re-enter the original model API key",
    retry: "Retry once",
    retryWarning: "Some requests may already be billed. Retry with up to this many extra calls?",
    platform: "The platform covers the cost.",
    calls: "Model calls",
    unknown: "Some results are unknown. These requests will not be resent automatically.",
    removeNote: "Pending learning will stop. Learned strategies and totals will remain.",
  },
  reflection: {
    afterMission: n => `After mission ${n}`, maintained: "Previous beliefs retained",
    title: "How AI beliefs evolved", observer: "Perspective", guess: "Beliefs at the time", actual: "Revealed role",
    hint: "Follow this AI’s decisions in order. Roles and others’ views are estimates made at the time. A dash means unrecorded.",
    lead: "Top Merlin guess", beforeStrike: "Before the strike", trust: "Trust in judgment", evil: "Chance of evil",
    suspects: "They suspect I’m evil", impression: "Their guess about me", confidence: "Confidence",
    evidence: "Evidence", counter: "Counterevidence", perspective: "How I think they see me",
    full: "All beliefs at this point", removed: "Belief withdrawn", forecast: "Speech forecast", response: "Reading their reply",
    expected: "Predicted vote", observed: "Public vote", approve: "Approve", reject: "Reject",
    hit: "Matched", miss: "Missed", unknown: "Inconclusive", supported: "Supports forecast", contradicted: "Contradicts forecast",
    suspicion: "Suspicion of me", up: "Higher", down: "Lower", same: "Unchanged", statement: "What I said",
  },
  recovery: {
    title: "Unfinished game", checking: "Checking saved game…", working: "Saving or restoring your game…",
    resume: "Continue game", takeover: "Take over", abandon: "Abandon game", saveExit: "Save and exit", retry: "Retry", retryFinish: "Retry saving review",
    confirmAbandon: "Abandon this game? Its save will be deleted. Used game credits will not be refunded.",
    confirmTakeover: "This game may be running in another window. Taking over will stop that window from advancing. Continue?",
    occupied: "This game is running in another window. You can take over.", lost: "This window no longer controls the game. Continue again from the home screen.",
    gone: "This game has ended or was abandoned.", exists: "An unfinished game already exists. Continue or abandon it first.",
    invalid: "This save is damaged or incompatible. Abandon it to start a new game.",
    saveFailed: "Save sync failed. Your progress is retained. Check your connection and retry.",
    localUnavailable: "This browser cannot save a local backup. Check cloud sync, or allow browser storage for local games.",
    apiKeyRequired: "This game uses your own model. Re-enter its API key to continue. The key is never stored in the save.",
    apiKey: "Original model API key", noCredits: "Your account has no game credits remaining.",
    awaitingCharge: "Credit check pending", retryStart: "Retry starting game",
    chargePending: "The credit deduction is pending. Retry in a moment to continue starting this game.",
    players: (count: number) => `${count}-player game`, spectator: "Spectator", player: (seat: number) => `Player ${seat}`, saved: "Saved",
  },
  ui: {
    navigation: "Navigation",
    lobby: "Round table lobby", lobbyNote: "Choose your seat. Let the deductions begin.", seats: "Choose a seat", configuration: "Game setup",
    overview: "Overview", rounds: "Review navigation", previous: "Previous round", next: "Next round",
    conversation: "Public speech", reasoning: "AI reasoning", noReasoning: "No matching AI reasoning was recorded.",
    noMission: "No mission was played this round", noMissions: "No missions were played in this game.", noConversation: "No speech was recorded this round.",
    roundNote: "Explore each round's speeches and reasoning, with team votes in proposal order.",
    advancedStats: "Model timing", pending: "In progress",
  },
  app: {
    title: "AI Avalon",
    tagline: "One player. A table of talking AIs.",
    localeShort: "EN",
    switchTo: "Switch to English",
  },

  roles: R,

  seat: {
    short: (id) => `Seat ${toDisplaySeatNumber(id)}`,
    named: (id, name) => `Seat ${toDisplaySeatNumber(id)} (${name})`,
    withYou: (base) => `${base} (you)`,
    you: "you",
    leader: "Leader",
  },

  team: {
    label: { GOOD: "Good", EVIL: "Evil" },
  },

  common: {
    round: (n) => `Mission ${n}`,
  },

  shell: {
    restart: "Restart",
  },

  auth: {
    title: "Sign in to play",
    description:
      "The public deployment uses the remote model. Each account starts with 2 game credits. Confirm your email to start playing.",
    loading: "Checking your session...",
    modeLabel: "Sign in or sign up",
    signInTab: "Sign in",
    signUpTab: "Sign up",
    email: "Email",
    password: "Password",
    signInSubmit: "Sign in",
    signUpSubmit: "Sign up",
    submitting: "Submitting...",
    googleSignIn: "Continue with Google",
    googleSubmitting: "Redirecting to Google...",
    passwordDivider: "or use email",
    confirmEmail:
      "The confirmation email has been sent. Open it to confirm your account, then come back and sign in.",
    signedIn: "Signed in.",
    accountInfo: "Account info",
    accountDialogDescription:
      "Review this account and its game credits, change the password, or sign out.",
    accountCloseAria: "Close account info",
    localMode: "Local mode",
    localModeNote: "No account enabled",
    signOut: "Sign out",
    signingOut: "Signing out...",
    changePassword: "Change password",
    sendingPasswordReset: "Sending email...",
    passwordResetSent: "Password reset email sent. Open your inbox to continue.",
    updatePasswordTitle: "Change password",
    updatePasswordDescription:
      "After opening the reset link from your email, set your new password here.",
    newPassword: "New password",
    confirmPassword: "Confirm new password",
    updatePasswordSubmit: "Save new password",
    updatingPassword: "Saving...",
    passwordMismatch: "The two passwords do not match",
    passwordUpdated: "Password updated. Use the new password next time you sign in.",
    unknownEmail: "Signed-in account",
    creditsLoading: "Loading credits...",
    creditsTotal: (n) => `${plural(n, "1 game", `${n} games`)} left`,
    creditsUnavailable: "Credits unavailable",
    localCredits: (n) => `${plural(n, "1 site credit", `${n} site credits`)} left`,
    paidCreditsUnavailable: "Purchased credits are temporarily unavailable. Try again shortly.",
    buyCredits: "Buy game credits",
    closePurchaseAria: "Close credit purchase",
    purchaseDescription: "Choose a credit pack on Watcha Pay. Return here after checkout to see your balance.",
    purchaseLoading: "Getting checkout link…",
    purchaseUnavailable: "Checkout is temporarily unavailable.",
    purchaseQr: "Watcha Pay checkout QR code",
    openCheckout: "Open Watcha Pay checkout",
    retryPurchase: "Get a new checkout link",
    refreshCredits: "Refresh credits",
    errorPrefix: (message) => `Authentication failed: ${message}`,
    userLlm: {
      title: "Use your own LLM",
      closeAria: "Close your LLM settings",
      description:
        "When enabled, new remote games in this session use your OpenAI-compatible config and do not spend site game credits.",
      enabled: "Enabled",
      off: "Off",
      provider: "Provider",
      providerLabel: {
        deepseek: "DeepSeek",
        qwen: "Qwen",
        openai: "OpenAI",
        custom: "Custom compatible API",
      },
      apiKey: "API Key",
      model: "Model",
      modelPlaceholder: "e.g. deepseek-chat / gpt-5-nano",
      baseUrl: "Base URL",
      baseUrlPlaceholder: "Leave blank for the provider default",
      qwenBaseUrlHint: "For QwenCloud, use a pay-as-you-go API key and enter the Base URL for its region.",
      temperature: "Temperature",
      temperatureHint: "Enter 0–2 or leave blank for the model default. For gpt-5-nano, leave it blank.",
      maxTokens: "Max tokens",
      maxTokensPlaceholder: "Leave blank for provider default",
      extraBody: "Extra body JSON",
      extraBodyPlaceholder: '{ "reasoning_effort": "minimal" }',
      sessionOnly:
        "The API key only stays in this page's memory. Refreshing or closing the tab clears it.",
      save: "Save and enable",
      disable: "Disable",
      clear: "Clear",
      saved: "Your LLM is enabled. New remote games in this session will use this config.",
      disabled: "Your LLM is disabled. New remote games will use the platform model.",
      cleared: "Your LLM config has been cleared.",
      error: {
        API_KEY_REQUIRED: "Enter an API key",
        MODEL_REQUIRED: "Enter a model name",
        BASE_URL_REQUIRED: "Custom compatible APIs require a Base URL",
        BASE_URL_INVALID: "Base URL must be an http or https URL",
        TEMPERATURE_INVALID: "Temperature must be a number from 0 to 2, or default",
        MAX_TOKENS_INVALID: "Max tokens must be a positive integer",
        EXTRA_BODY_INVALID: "Extra body is not valid JSON",
        EXTRA_BODY_OBJECT: "Extra body must be a JSON object",
        UNSAFE_SETTINGS: "Enter credentials only in API Key. Remove credentials, query strings and fragments from the base URL.",
        EXTRA_BODY_RESERVED: "Extra body cannot override model or messages",
      },
    },
  },

  history: {
    title: "Past games",
    loading: "Loading history...",
    retry: "Retry",
    loadingReview: "Loading replay...",
    empty: "Finished remote games will be saved here automatically.",
    localModeEmpty: "Enable account sign-in to show remote game replays here.",
    unavailable: "Replay history is unavailable",
    saveFailed: "The game ended, but its replay could not be saved",
    delete: "Delete replay",
    deleteTitle: "Delete this replay?",
    deleteDescription: (title) =>
      title ? `Remove "${title}" from your history. This will not restore spent credits.` : "Remove this replay from your history.",
    deleteCancel: "Cancel",
    deleteConfirm: "Delete",
    deleting: "Deleting...",
    deleteFailed: "Could not delete this replay. Try again later.",
    deleteAria: (title) => `Delete replay: ${title}`,
    backHistory: "Back to past games",
    backHome: "Back to home",
    itemTitle: (endedAt, winner) => `${endedAt} · ${winner} won`,
    score: (good, evil) => `Good ${good} / Evil ${evil}`,
    calls: (count) => `${plural(count, "1 model call", `${count} model calls`)}`,
    spectated: (playerCount) => `${playerCount} players · watched`,
    seated: (playerCount, humanSeat) =>
      `${playerCount} players · Seat ${toDisplaySeatNumber(humanSeat)}`,
    itemAria: (endedAt, winner, score, playerLine) =>
      `Replay from ${endedAt}, ${winner} won, ${score}, ${playerLine}`,
  },

  tutorial: {
    trigger: "Guide",
    triggerAria: "Open the beginner guide",
    title: "Avalon, from the table up",
    description: "Four steps through the game flow and what each role can actually see.",
    stepsLabel: "Guide steps",
    closeAria: "Close the guide",
    previous: "Previous",
    next: "Next",
    finish: "Done",
    progress: (current, total) => `${current} / ${total}`,
    stepAria: (step, total, title) => `Step ${step} of ${total}: ${title}`,

    steps: {
      goal: {
        tab: "Winning",
        eyebrow: "Start at the finish",
        title: "Three missions are only Good's first gate",
        intro:
          "The mission score is not the whole game. Whether Merlin stays hidden to the end decides if Good's three points count.",
        goodTitle: "Good",
        goodBody:
          "Complete 3 missions, then keep Merlin out of the Assassin's final pick. Good must do both to win.",
        evilTitle: "Evil",
        evilBody:
          "Sabotage 3 missions, hit the rejection limit in one mission round, or name Merlin at the end. Any one route wins.",
        note:
          "So when Good reaches 3 points first, the game does not end — one final strike is still on the table.",
      },

      proposal: {
        tab: "Teams",
        eyebrow: "The first half of a mission round",
        title: "The whole table must clear the team",
        intro:
          "Every round begins by deciding who goes on the mission. The Leader names a team, but cannot send it alone.",
        leaderTitle: "The Leader picks",
        leaderBody:
          "Pick the required number of players. The Leader may include themselves or stay off the team.",
        discussTitle: "The table talks",
        discussBody:
          "The Leader explains the team, then everyone else gets a turn to support it, challenge it, or defend themselves.",
        voteTitle: "Everyone votes in public",
        voteBody:
          "All players approve or reject at the same time. Approval must be a strict majority; a tie rejects.",
        note:
          "Leadership advances after every proposal, passed or not. A rejection restarts team building for the same mission; reaching that round's rejection limit gives Evil the game.",
      },

      mission: {
        tab: "Mission",
        eyebrow: "After a team passes",
        title: "Mission cards reveal a count, never a name",
        intro:
          "Only team members submit mission cards. The result shows how many succeeded and failed, but never who played each card.",
        goodTitle: "Good can only succeed",
        goodBody:
          "Success is Good's only legal choice. The interface is not hiding another button; the rules do not allow a fail card.",
        evilTitle: "Evil can blend in",
        evilBody:
          "Evil may fail the mission or play success to stay hidden. A successful mission does not prove the team was all Good.",
        threshold:
          "Usually 1 fail card defeats a mission. With 7 or more players, Mission 4 needs 2. A single fail there still proves at least one Evil player was on the team, even if the mission succeeds.",
        assassinationTitle: "Assassinating Merlin",
        assassinationBody:
          "After the third successful mission, the Assassin names one player. If you are the Assassin, you can also choose Assassinate during play to strike early. Hit Merlin and Evil wins. Miss and Good wins.",
      },

      roles: {
        tab: "Sight",
        eyebrow: "Role sight lab",
        title: "Change roles and the whole table changes",
        intro:
          "Choose any role below to see the real restricted view they receive at the start. The ability and every knowledge line are shared with the live game.",
        pickerLabel: "Choose a role to inspect",
        sampleNote:
          "This is a separate ten-player sample table. It never reads or changes the game in progress.",
      },
    },
  },

  thinking: {
    title: "AI is acting",
    single: (kind, who) => `${who} is ${en.thinking.kind[kind]}`,
    multiple: (kind, count) =>
      `${count} ${plural(count, "AI is", "AIs are")} ${en.thinking.kind[kind]}`,
    // 接在座位名后面：「Seat 3 (Ann) is picking the mission team」
    kind: {
      TEAM_PROPOSAL: "picking the mission team",
      SPEECH: "preparing to speak",
      VOTE: "voting",
      MISSION_CARD: "submitting mission cards",
      ASSASSINATION: "choosing the assassination target",
    },
    detail: {
      TEAM_PROPOSAL: "Waiting for the Leader's team and public pitch.",
      SPEECH: "Waiting for the current speaker to take a position.",
      VOTE: "Waiting for the simultaneous team vote; results reveal together.",
      MISSION_CARD: "Waiting for mission players to submit anonymous cards.",
      ASSASSINATION: "Waiting for the Assassin's final target.",
    },
    seconds: (n) => `waiting ${n}s`,
  },

  spectator: {
    introTitle: "This table is all AI",
    introNote:
      "Roles are already dealt, but every card starts face down. Flip whoever you " +
      "want, whenever you want — and flip them back.",
    start: "Start watching",
    badge: "Watching",
    exit: "Stop watching",

    deckTitle: "Identities",
    faceDown: "Face down",
    faceDownHint: "Tap to reveal",
    flipAria: (id) => `Reveal the identity of Seat ${toDisplaySeatNumber(id)}`,
    hideAria: (id) => `Hide the identity of Seat ${toDisplaySeatNumber(id)}`,
    revealAll: "Reveal all",
    hideAll: "Hide all",
    revealedCount: (n, total) => `${n} of ${total} revealed`,

    pauseField: "Pace",
    pause: "Pause",
    resume: "Resume",
    paused: "Paused",
    pace: {
      slow: "Slow",
      normal: "Normal",
      fast: "Fast",
      instant: "Instant",
    },

    mindsTitle: "What the AI is thinking",
    mindsExpand: "Show",
    mindsCollapse: "Hide",
    mindsSpoilerNote:
      "This is the model's private reasoning, and it spoils — including what it " +
      "believes about everyone else.",
    mindsEmpty: "Reveal an identity and that seat's reasoning shows up here.",
    mindsWaiting: "Nothing to show yet.",
    mindsAuto: "model not called",
  },

  track: {
    fail: (failCount) => `Failed · ${plural(failCount, "1 fail", `${failCount} fails`)}`,
    successWithFails: (failCount) =>
      `Succeeded · ${plural(failCount, "1 fail", `${failCount} fails`)}`,
    success: "Succeeded",
    inProgress: "In progress",
    attempt: (n) => `Proposal ${n}`,
    rejectWarning: "One more rejection and Evil wins outright.",

    title: "Missions",
    score: (good, evil, toWin) => `Good ${good} · Evil ${evil} · first to ${toWin}`,
    good: (n) => `Good ${n}`,
    evil: (n) => `Evil ${n}`,
    toWin: (n) => `first to ${n}`,
    notStarted: "not started",
    nodeAria: (label, teamSize, doubleFail, detail) =>
      `${label}, ${teamSize} on the team` +
      `${doubleFail ? ", needs 2 fail cards to fail" : ""}, ${detail}`,
    rejects: "Failed team votes this round",
    rejectsAria: (count, max) =>
      `Team votes have failed ${plural(count, "once", `${count} times`)} in a row this round, limit ${max}`,
  },

  table: {
    phase: PHASE,
    /** 全部是不带人称的不定式：「your turn to vote」与「waiting for Seat 3 to vote」共用 */
    verb: {
      ROLE_REVEAL: "confirm",
      TEAM_BUILDING: "propose a team",
      PROPOSAL_DISCUSSION: "speak",
      TEAM_VOTE: "vote",
      MISSION_EXECUTION: "play a mission card",
      ASSASSINATION: "decide",
    },
    /** 量词在英文里后置，见 progress() */
    counter: {
      ROLE_REVEAL: "confirmed",
      PROPOSAL_DISCUSSION: "have spoken",
      TEAM_VOTE: "voted",
      MISSION_EXECUTION: "cards in",
    },
    gameOver: "The game is over.",
    settling: "Resolving…",
    yourTurn: (verb) => `Your turn to ${verb}.`,
    waitingOne: (who, verb) => `Waiting for ${who} to ${verb}.`,
    waitingMany: (count, verb, includesYou) =>
      `Waiting for ${count} players to ${verb}${includesYou ? ", you included" : ""}.`,
    // 中文是「已投 3 / 7」，英文是「3 / 7 voted」——同一个函数，不同的语序
    progress: (counter, submitted, required) => `${submitted} / ${required} ${counter}`,
    roundLabel: (round, rejectCount, maxRejects) =>
      `Mission ${round} · rejected ${rejectCount} / ${maxRejects}`,

    onTeam: "on the team",
    acting: "acting now",
    done: "submitted",
  },

  role: {
    toneLabel: {
      plain: "You do not know their role",
      self: "You",
      evil: "You know they are Evil",
      unsure: `${R.MERLIN.label} or ${R.MORGANA.label}`,
      good: "Good side",
    },
    noKnowledge: "You have no extra information at all. Deduction only.",
    isEvilLine: (who) => `${who} is Evil.`,
    merlinOrMorganaLine: (a, b) =>
      `One of ${a} and ${b} is ${R.MERLIN.label} and the other is ${R.MORGANA.label}, ` +
      `but you cannot tell which is which.`,
    mordredPresent: (total, seen) =>
      `There are ${total} Evil players this game and you can see only ${seen} — ` +
      `${R.MORDRED.label} is at this table.`,
    mordredAbsent: (total) =>
      `You can see all ${total} Evil players. There is no ${R.MORDRED.label}.`,

    noSeat: "You have no seat this game; the spectator view is not built yet.",
    seatLine: (count, id) => `${count} players · you are Seat ${toDisplaySeatNumber(id)}`,
    start: "Got it, begin",
    tapToReveal: "Tap to see your role",
    flipToFront: "Reveal your role",
    flipToBack: "Turn the card back over",
    cardTitle: "Role Card",
    closeCard: "Close role card",
    knowledgeTitle: "What you know",
  },

  voice: {
    toggle: "AI voice",
    skip: "Skip speech",
    loading: "Preparing audio",
    playing: "Playing speech",
    paused: "Speech paused",
    unavailable: "Voice unavailable",
    speaker: (name) => `${name} is speaking`,
  },

  feed: {
    groupProposal: (round, attempt) => `Mission ${round} · proposal ${attempt}`,

    title: "Speeches",
    nextSpeech: "Next speech",
    empty: "Nobody has spoken yet.",
    silent: SILENT,
    kind: { proposal: "team pitch" },
    speaker: (id, name) => `Seat ${toDisplaySeatNumber(id)} · ${name}`,
  },

  vote: {
    title: "Team vote",
    approved: "approved",
    rejected: "rejected",
    forcedNote: "last attempt — no vote was held",
    tally: (approve, reject) => `${approve} approve / ${reject} reject`,
    approveLabel: "Approve",
    rejectLabel: "Reject",
    nobody: "nobody",
    cardAria: (outcome, detail, approve, reject) =>
      `Team vote ${outcome}, ${detail}. Approved by: ${approve}. Rejected by: ${reject}.`,

    matrixTitle: "Vote record",
    resultCol: "Result",
    matrixHint: "A shaded cell means that seat was on the team; ◆ marks the Leader.",
    matrixEmpty: "No team vote has been settled yet.",
    rowLabel: (round, attempt) => `${round}-${attempt}`,
    rowAria: (label, outcome, detail) => `Proposal ${label}, ${outcome}, ${detail}`,
    cellAria: (seat, vote, onTeam) =>
      `${seat} ${vote}${onTeam ? ", was on the team" : ""}`,
    cellNone: "did not vote",
  },

  turn: {
    joinSeatParts: (parts) => parts.join(", "),
    failsNote: (failsRequired) => `This mission needs ${failCards(failsRequired)} to fail.`,

    heading: "Your turn",
    unsupported: (kind) => `This step (${kind}) has no panel yet.`,
    picked: (n, total, full) =>
      `${n} / ${total} picked${full ? " — deselect someone to swap" : ""}`,
    statementLabel: "Team pitch",
    speechLabel: "Speech",
    submitTeam: "Submit team",
    needMore: (n) => `${n} more to pick`,
    teamPreview: "This team",
    pickOnTable: "Pick players on the round table to the left, then confirm here.",

    team: {
      title: "You are the Leader this round",
      hint: (teamSize, round) =>
        `Pick ${teamSize} players for Mission ${round}. You may pick yourself.`,
      statementHint:
        "This doubles as your speech in this round's team talk — once you submit the " +
        "team, the discussion will not come back to you.",
      placeholder: "Why these players?",
    },

    speech: {
      title: "Your turn to speak",
      hintProposal: "Take a position on this team: should it go, and why.",
      placeholderProposal: "What do you make of this team?",
      skipLabel: SKIP_LABEL,
    },

    vote: {
      title: "Vote on this team",
      hint:
        "Everyone votes at the same time. You cannot see anyone else's vote first. " +
        "Results are revealed together.",
      approve: "Approve",
      approveDetail: "Send this team on the mission",
      reject: "Reject",
      rejectDetail: "Turn the team down; leadership passes on",
      warning: (rejectCount) =>
        `This round has already been rejected ${plural(rejectCount, "once", `${rejectCount} times`)}. ` +
        `One more hits the limit and Evil wins outright.`,
    },

    mission: {
      title: (round) => `You are on Mission ${round}`,
      hint:
        "Your card is anonymous. All that becomes public is how many succeeded and how many failed.",
      success: "Success",
      successDetail: "Play a success card",
      fail: "Fail",
      failDetail: "Play a fail card",
      onlySuccessNote:
        "You are Good, so success is your only option. The engine enforces that — " +
        "the interface is not hiding a second button.",
    },

    assassination: {
      title: `Name ${R.MERLIN.label}`,
      hint:
        `Good has taken three missions. Name ${R.MERLIN.label} correctly and Evil steals the ` +
        `game; miss and Good wins. Your allies and you yourself are on the list too.`,
    },
  },

  strike: {
    start: "Assassinate",
    humanAbility: "You know every Evil player except Oberon. Choose Assassinate during play to strike early, or wait for three successful missions. Hit Merlin and Evil wins. Miss and Good wins.",
    prompt: "End mission play and move straight to the assassination? If you hit Merlin, you win. If you miss, you lose.",
    cancel: "Cancel",
    confirmStart: "Confirm assassination",
    earlyHint: (score) => `The mission score is ${score}. Choose the player you think is Merlin. Hit Merlin and Evil wins. Miss and Good wins. You can also choose yourself or an ally.`,
    earlyResult: (hit, score) => `The mission score is ${score}. The Assassin struck early and ${hit ? "found" : "missed"} Merlin.`,
    riskSelf: `You cannot be ${R.MERLIN.label}. Strike yourself and Good wins outright.`,
    riskAlly: "They are your ally. Strike an ally and Good wins outright.",
    allKnown: (total) =>
      `You know all ${total} Evil players. Everyone else on this list is Good.`,
    someHidden: (total, known, unknown) =>
      `There are ${total} Evil players: you, the ${known} ${plural(known, "ally", "allies")} ` +
      `you know, and ${unknown} you cannot identify — ${R.OBERON.label} is at this table, ` +
      `and he cannot be ${R.MERLIN.label} either.`,
    pickSomeone: "Pick someone first",
    confirm: (id, name) => `It is them: Seat ${toDisplaySeatNumber(id)} (${name})`,
    yourself: "yourself",

    pickOne: "Pick one player",
    pickOnTable: "Pick a target on the round table to the left, then confirm here.",
    targetPreview: "Strike target",
  },

  gameOver: {
    winner: (teamLabel) => `${teamLabel} wins`,
    reason: {
      THREE_MISSIONS: "Evil sabotaged three missions",
      REJECT_LIMIT: "Too many rejections in one round — Evil takes the game",
      ASSASSINATION_HIT: `Good finished three missions, but the ${R.ASSASSIN.label} found ${R.MERLIN.label}`,
      ASSASSINATION_MISS: `Good finished three missions and the ${R.ASSASSIN.label} missed ${R.MERLIN.label}`,
    },
    kind: {
      TEAM_PROPOSAL: "Team",
      SPEECH: "Speech",
      VOTE: "Vote",
      MISSION_CARD: "Mission card",
      ASSASSINATION: "Assassination",
    },
    hit: `The strike found ${R.MERLIN.label}`,
    miss: "The strike missed",
    unknownRole: "Role unknown",
    noMerlin: `There is no ${R.MERLIN.label} this game`,
    merlinIs: (who) => `${R.MERLIN.label} was ${who}`,
    missionSuccess: "Succeeded",
    missionSuccessWithFails: (failCount) => `Succeeded · ${failCards(failCount)}`,
    missionFail: (failCount) => `Failed · ${failCards(failCount)}`,
    flagSchema: "schema fallback",
    flagRescued: "legality fallback",
    flagAuto: "no model call",

    title: "Game over",
    again: "Play again",
    noSeat: "You had no seat this game, so there is no perspective to review.",
    // 后面紧接着 youWon / youLost，所以这里用破折号收尾而不是句号
    youAre: (roleLabel) => `You were ${roleLabel} — `,
    youWon: "you won",
    youLost: "you lost",
    spectated: "You only watched this one.",
    strikeTitle: "Assassination",
    strikeLine: (assassin, target) => `${assassin} named ${target}, who was`,
    period: ".",
    allRoles: "Every role",
    seatRole: (seat, role) => `${seat}: ${role}`,
    opinionLine: (who, content) => `${who}: ${content}`,
    failSourceTitle: "Where the fails came from",
    onTeam: (labels) => `On the mission: ${labels.join(", ")}`,
    failedBy: (labels) => `Played a fail card: ${labels.join(", ")}`,
    timingTitle: "AI thinking time",
    timingRow: (count, avg, max) =>
      `${plural(count, "1 call", `${count} calls`)} · avg ${avg} · slowest ${max}`,
    timingSummary: (asked, total, auto) =>
      `${plural(asked, "1 model call", `${asked} model calls`)}, ${total} in total; ` +
      `another ${auto} had a single legal action and skipped the model.`,
    reviewTitle: "Game replay",
    reviewNote:
      "Under each line is what that player was actually thinking when they said it. Nobody can see any of this while the game is running.",
    mindLabel: "Reasoning",
    tailTitle: "Other reasoning this round (votes / mission cards / assassination)",
    tailCount: (n) => `${plural(n, "1 decision", `${n} decisions`)} · open`,
  },

  actionProblem: {
    WRONG_ACTION: (p) => `You cannot ${p.got} right now. Available: ${p.allowed.join(" / ")}`,
    SYSTEM_ACTION: (p) => `${p.got} is not something the interface submits`,
    NOT_YOUR_SEAT: (p) => `You cannot act for Seat ${toDisplaySeatNumber(p.seat)}`,
    TEAM_SIZE: (p) => `This mission needs ${p.need} players; you picked ${p.got}`,
    TEAM_DUPLICATE: () => "The same seat is on the team twice",
    SEAT_MISSING: (p) => `Seat ${toDisplaySeatNumber(p.seat)} does not exist`,
    VOTE_NOT_OFFERED: () => "That vote is not one of your options",
    GOOD_CANNOT_FAIL: () => "Your side cannot play a fail card",
    BAD_TARGET: (p) => `Seat ${toDisplaySeatNumber(p.seat)} is not a legal target`,
    NO_GAME: () => "There is no game running",
  },

  engineError: {
    ILLEGAL_PHASE: "That is not possible in the current phase",
    NOT_YOUR_TURN: "It is not that seat's turn yet",
    INVALID_TEAM: "That team is not legal",
    DUPLICATE_SUBMISSION: "That step has already been submitted",
    GOOD_CANNOT_FAIL: "Good cannot play a fail card",
    INVALID_TARGET: "That assassination target is not legal",
    CONFIG_INVALID: "This game setup is not legal. Fix it and start again",
    INTERNAL: "The engine hit an unexpected problem and this game cannot continue",
  },

  aiError: {
    CONFIG_MISSING:
      "The server has no real model configured. Set a provider and key in .env.local, or switch to mock",
    PROVIDER_REJECTED:
      "The model service refused the call; usually the key, the model name, or the balance",
    PROVIDER_UNAVAILABLE:
      "Could not reach the model service, or it is temporarily down. Try again shortly",
    PROVIDER_TIMEOUT: "The model did not finish thinking in time. Your progress is retained; you can retry",
    BAD_REQUEST: "The model service could not process this request; details are in the browser console",
    AUTH_REQUIRED: "Sign in before starting a remote model game",
    GAME_SESSION_REQUIRED: "This remote game session is no longer valid. Start a new game",
    QUOTA_EXHAUSTED: "This account has no game credits left",
    AI_CALL_LIMIT: "This game has reached its model call limit. Start a new game",
  },

  configIssue: {
    PLAYER_COUNT_UNSUPPORTED: (p) =>
      `The player count must be a whole number from ${p.min} to ${p.max}; it is ${p.playerCount}`,
    ROLE_COUNT_MISMATCH: (p) =>
      `${p.roleCount} roles for ${p.playerCount} players — those have to match`,
    TEAM_SPLIT_MISMATCH: (p) =>
      `A ${p.playerCount}-player game needs ${p.expectedGood} Good and ${p.expectedEvil} Evil; ` +
      `this is ${p.good} Good and ${p.evil} Evil`,
    ROLE_BOUND_VIOLATION: (p) =>
      p.min === p.max
        ? `There must be exactly ${p.min} ${roleLabel(p.role)}; there ${p.n === 1 ? "is" : "are"} ${p.n}`
        : `${roleLabel(p.role)} must be between ${p.min} and ${p.max}; there ${p.n === 1 ? "is" : "are"} ${p.n}`,
    MISSION_TABLE_MISMATCH: (p) =>
      `The mission setup does not match the rules table for ${p.playerCount} players`,
    BELOW_RECOMMENDED_COUNT: (p) =>
      `${roleLabel(p.role)} is recommended for ${p.recommended} players and up; this game has ${p.playerCount}`,
  },

  setup: {
    playerCount: "Players",
    freeEvilSlots: (n) => `Free Evil slots: ${n}`,
    freeEvilAria: "Free Evil slots",
    fixedEvil:
      `At this player count the composition is fixed: Evil is always ` +
      `${R.MORGANA.label} and the ${R.ASSASSIN.label}.`,
    rolesField: "Roles this game",
    missionsField: "Missions",
    modelField: "Call model",
    modelNote:
      "mock makes no network calls and costs nothing. remote goes through /api/ai and " +
      "needs a provider and key set in .env.local.",
    modelCallsField: "Call model",
    modelCallsAria: "Toggle model calls",
    modelCallsOn: "remote · call model",
    modelCallsOff: "mock · no model calls",
    balanceNote: (message) => `${message}. This is a balance suggestion, not a blocker.`,
    spectateHint:
      "Leave every seat empty and the whole table is AI — you just watch. Identities " +
      "start face down; flip any of them whenever you like.",
    spectateCostNote:
      "Every turn of a spectated game calls the model, roughly 60–116 calls a game, " +
      "with no human turn to slow it down. Watch your spend in remote mode.",
    standUp: "Stand up and watch",
    sitDown: "Sit back down",
    personaField: "AI personas",
    personaNote:
      "Assign any AI seat yourself. Seats left on Random are filled from the remaining roster when the game starts.",
    personaCount: (selected, total) => `${selected}/${total} assigned`,
    personaClearAll: "Make all random",
    personaSeat: (id) => `Seat ${toDisplaySeatNumber(id)} AI`,
    personaRandom: "Random assignment",
    personaRandomNote:
      "Drawn from unused personas when the game starts, with no duplicates at the table.",
    personaChooseAria: (id, name) =>
      `Seat ${toDisplaySeatNumber(id)} AI, current persona: ${name}`,
    personaDialogTitle: (id) => `Choose a persona for Seat ${toDisplaySeatNumber(id)}`,
    personaDialogDescription:
      "The roster controls the AI's name, voice, and habits of thought. It never reveals or changes their hidden role.",
    personaCloseAria: "Close persona roster",
    personaSearchAria: "Search personas",
    personaSearchPlaceholder: "Search names, traits, speaking styles, or reasoning…",
    personaEmpty: "No personas match that search.",
    personaUsedBy: (id) => `Used by Seat ${toDisplaySeatNumber(id)}`,
    personaReasoning: "Notices first: ",
    rolePreferenceField: "Role preference",
    rolePreferenceRandom: "Random role",
    rolePreferenceChooseAria: (current) => `Choose role preference, currently ${current}`,
    rolePreferenceMissing: (role) => `${role} is absent; starts as random`,
    submit: "Take the seat",
    spectate: "Start watching",
    starting: "Starting...",
    startRemoteFailed: "Could not create a remote model game",
    seatAriaSelf: (id) => `Seat ${toDisplaySeatNumber(id)}, selected`,
    seatAria: (id) => `Seat ${toDisplaySeatNumber(id)}`,
    goodCount: (n) => `Good ${n}`,
    evilCount: (n) => `Evil ${n}`,
    seatHintIdle: "Choose a seat to play, or start watching",
    seatHintSeated: (id) =>
      `Seat ${toDisplaySeatNumber(id)} selected · tap again to clear`,
    missionsNote: "The number is how many players go on that mission.",
    doubleFailNote: "The mission marked ✳ needs 2 fail cards to fail.",
  },
};
