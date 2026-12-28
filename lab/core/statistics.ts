import type { Interval } from "./research";

export function wilson(k: number, n: number): Interval | null {
  if (!n) return null;
  const p = k / n,
    z = 1.959963984540054,
    q = (z * z) / n;
  const center = p + q / 2,
    half = z * Math.sqrt((p * (1 - p) + q / 4) / n);
  return [k === 0 ? 0 : (center - half) / (1 + q), k === n ? 1 : (center + half) / (1 + q)];
}

// Self-contained so the Node adapter can run exactly this function in a worker.
export function bootstrap(effects: number[], seed: number, iterations: number): Interval | null {
  const n = effects.length;
  if (n < 2) return null;
  function random() {
    let x = (seed = (seed + 0x6d2b79f5) | 0);
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  const means = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    let total = 0;
    for (let j = 0; j < n; j++) total += effects[Math.floor(random() * n)]!;
    means[i] = total / n;
  }
  means.sort();
  function percentile(p: number) {
    const at = (iterations - 1) * p,
      lo = Math.floor(at),
      hi = Math.ceil(at);
    return means[lo]! + (means[hi]! - means[lo]!) * (at - lo);
  }
  return [percentile(0.025), percentile(0.975)];
}

export class Timings {
  eligible = 0;
  private values: number[] = [];
  add(value: number | null | undefined) {
    this.eligible++;
    if (value != null) this.values.push(value);
  }
  summarize() {
    const values = this.values.sort((a, b) => a - b);
    const n = values.length;
    return {
      n,
      eligible: this.eligible,
      mean: n ? values.reduce((a, b) => a + b, 0) / n : null,
      p50: values[Math.ceil(0.5 * n) - 1] ?? null,
      p95: values[Math.ceil(0.95 * n) - 1] ?? null,
    };
  }
}
