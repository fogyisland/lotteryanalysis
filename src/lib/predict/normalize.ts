// Phase 1: normalize raw provider outputs to a common probability space.
// Bayes/Markov arrive as counts or probs; DL arrives as unnormalized logits.

export function l1Normalize(scores: number[]): number[] {
  if (scores.length === 0) throw new Error('l1Normalize: empty input');
  const sum = scores.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    return scores.map(() => 1 / scores.length);
  }
  return scores.map((s) => s / sum);
}

export function softmaxWithTemperature(logits: number[], T: number): number[] {
  if (logits.length === 0) return [];
  // Numerical safety: subtract maxLogit BEFORE dividing by T to avoid overflow/NaN when T < 1.
  const temp = Math.max(T, 1e-5);
  const maxLogit = Math.max(...logits);
  const expVals = logits.map((l) => Math.exp((l - maxLogit) / temp));
  const sumExp = expVals.reduce((a, b) => a + b, 0);
  return expVals.map((e) => e / sumExp);
}