/**
 * Linear -> Todoist label sync.
 *
 * Only the labels listed here are synced. A Linear label matches when its name,
 * lowercased and trimmed, equals one of them; on the Todoist side it is written
 * in exactly this (lowercase) form. Any other Todoist label on the task is left
 * untouched, so labels added by hand in Todoist survive every sync.
 *
 * Current set: Neurosprint energy modes, routed by Reclaim's Todoist rules to the
 * Reclaim Hours of the same name.
 */
export const SYNCED_LABELS = ["фундамент", "драйв", "кайф"];

const normalize = (name: string) => name.trim().toLowerCase();

/**
 * The synced Todoist labels for an issue's Linear label names.
 * Returns undefined when the payload carried no labels at all (so callers can
 * leave the task's labels alone instead of wiping them).
 */
export function linearToTodoistLabels(
  linearLabelNames: string[] | undefined
): string[] | undefined {
  if (!linearLabelNames) return undefined;
  const wanted = new Set(linearLabelNames.map(normalize));
  return SYNCED_LABELS.filter((label) => wanted.has(label));
}

/**
 * The task's new label list: its current labels minus every synced label,
 * plus the synced labels the Linear issue has now.
 */
export function mergeTodoistLabels(
  currentLabels: string[],
  syncedFromLinear: string[]
): string[] {
  const synced = new Set(SYNCED_LABELS);
  const kept = currentLabels.filter((label) => !synced.has(normalize(label)));
  return [...kept, ...syncedFromLinear];
}

/** True when both lists hold the same labels, ignoring order. */
export function sameLabels(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((label) => set.has(label));
}
