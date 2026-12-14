// Linear sends t-shirt estimates as numbers: XS=1, S=2, M=3, L=5, XL=8.
// Reclaim (1.0) reads a duration tag like "[90m]" from the Todoist task
// description, so map each size to minutes. Sizes not listed get no tag and
// Reclaim falls back to its default task duration.
const MINUTES_BY_ESTIMATE: Record<number, number> = {
  1: 30, // XS
  2: 60, // S
  3: 90, // M
  5: 120, // L
};

export function reclaimDurationTag(estimate: number | null | undefined): string | undefined {
  if (estimate == null) return undefined;
  const minutes = MINUTES_BY_ESTIMATE[estimate];
  return minutes ? `[${minutes}m]` : undefined;
}

export function todoistDescription(url: string, estimate: number | null | undefined): string {
  const tag = reclaimDurationTag(estimate);
  return tag ? `[Linear](${url}) ${tag}` : `[Linear](${url})`;
}
