export function learningLimits() {
  function limit(key: string, fallback: number, min = 0) {
    const n = Number(process.env[key] ?? fallback);
    return Number.isInteger(n) && n >= min && n <= 100000000 ? n : min;
  }
  return {
    user: limit("EXPERIENCE_PLATFORM_DAILY_USER_CALLS", 30),
    global: limit("EXPERIENCE_PLATFORM_DAILY_GLOBAL_CALLS", 1000),
    batch: Math.min(3, limit("EXPERIENCE_MAX_BATCH_GAMES", 3, 1)),
  };
}
