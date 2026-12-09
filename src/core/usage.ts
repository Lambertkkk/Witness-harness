/**
 * Token usage and cost tracking.
 * Prices from DeepSeek official (per 1M tokens, off-peak):
 *   deepseek-v4.1-flash: input $0.15 (cache miss) / $0.003 (cache hit), output $0.6
 *   LongCat-2.5: similar pricing tier
 * Using conservative estimates for real-time display.
 */
export type UsageStats = {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCost: number; // USD
};

const PRICING: Record<string, { input: number; output: number }> = {
  "deepseek-v4.1-flash": { input: 0.15 / 1_000_000, output: 0.6 / 1_000_000 },
  // Legacy id kept so usage recorded under the old name still prices.
  "deepseek-flash": { input: 0.15 / 1_000_000, output: 0.6 / 1_000_000 },
  "deepseek-v4-pro": { input: 0.66 / 1_000_000, output: 1.98 / 1_000_000 },
  "LongCat-2.5": { input: 0.15 / 1_000_000, output: 0.6 / 1_000_000 },
};

export class UsageTracker {
  private stats: UsageStats = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    estimatedCost: 0,
  };

  record(
    model: string,
    inputTokens: number,
    outputTokens: number,
    cachedTokens = 0,
  ): void {
    this.stats.inputTokens += inputTokens;
    this.stats.outputTokens += outputTokens;
    this.stats.cachedTokens += cachedTokens;
    this.stats.totalTokens += inputTokens + outputTokens;
    const price = PRICING[model] ?? PRICING["deepseek-flash"]!;
    // Cache hits are cheaper (e.g. $0.003 vs $0.15 for DeepSeek, ratio ~0.02)
    // ADR 0045: some gateways report cached_tokens > prompt_tokens; clamping
    // prevents a negative effective input (and thus a negative bill).
    const effectiveInput = Math.max(0, inputTokens - cachedTokens);
    this.stats.estimatedCost +=
      effectiveInput * price.input +
      cachedTokens * price.input * 0.02 +
      outputTokens * price.output;
  }

  get(): UsageStats {
    return { ...this.stats };
  }

  reset(): void {
    this.stats = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      estimatedCost: 0,
    };
  }

  /**
   * Fold another tracker's totals into this one (ADR 0028).
   *
   * A sub-agent runs its own AgentLoop with its own UsageTracker, so without
   * this its spend was invisible to /status — the reported bill silently
   * under-counted every exploration.
   */
  merge(other: UsageStats): void {
    this.stats.inputTokens += other.inputTokens;
    this.stats.outputTokens += other.outputTokens;
    this.stats.cachedTokens += other.cachedTokens;
    this.stats.totalTokens += other.totalTokens;
    this.stats.estimatedCost += other.estimatedCost;
  }

  format(): string {
    const s = this.stats;
    return `${s.totalTokens.toLocaleString()} tok · $${s.estimatedCost.toFixed(4)}`;
  }
}
