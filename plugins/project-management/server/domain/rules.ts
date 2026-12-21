/** Pure domain rules of the Project Management module (no framework, no I/O). */

export const DEFAULT_TASK_STATUSES: readonly string[] = ['todo', 'in_progress', 'done'];

/** Ordered task statuses from the org's module configuration (`defaultTaskStatuses`), defaulting when absent or malformed. */
export function taskStatusesOf(configuration: Readonly<Record<string, unknown>> | undefined): string[] {
  const raw = configuration?.defaultTaskStatuses;
  if (!Array.isArray(raw)) return [...DEFAULT_TASK_STATUSES];
  const statuses = [
    ...new Set(
      raw
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 40),
    ),
  ];
  return statuses.length > 0 ? statuses : [...DEFAULT_TASK_STATUSES];
}

/** The first status is the default of new tasks; the last one marks a task completed. */
export const initialStatus = (statuses: readonly string[]): string => statuses[0]!;
export const completionStatus = (statuses: readonly string[]): string => statuses[statuses.length - 1]!;
export const isKnownStatus = (statuses: readonly string[], status: string): boolean => statuses.includes(status);

/**
 * `completedAt` after a status change: set when entering the completion status, cleared when leaving it, otherwise kept.
 * `completedNow` is true only on the transition into completion (drives the `task_completed` event).
 */
export function completionTransition(
  statuses: readonly string[],
  previous: { status: string; completedAt: Date | null },
  nextStatus: string,
  now: Date,
): { completedAt: Date | null; completedNow: boolean } {
  const done = completionStatus(statuses);
  if (nextStatus === done)
    return {
      completedAt: previous.status === done ? (previous.completedAt ?? now) : now,
      completedNow: previous.status !== done,
    };
  return { completedAt: null, completedNow: false };
}

/**
 * Project limit check (`limit.projects`): `limit === null` means unlimited. `current` counts ACTIVE projects (archived ones
 * do not consume the limit), `increment` the projects about to become active.
 */
export const isWithinProjectLimit = (limit: number | null | undefined, current: number, increment = 1): boolean =>
  limit === null || limit === undefined || current + increment <= limit;

export const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ');
