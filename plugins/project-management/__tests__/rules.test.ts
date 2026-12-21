import {
  completionStatus,
  completionTransition,
  DEFAULT_TASK_STATUSES,
  initialStatus,
  isKnownStatus,
  isWithinProjectLimit,
  normalizeName,
  taskStatusesOf,
} from '../server/domain/rules';

describe('task statuses', () => {
  it('defaults when the configuration is absent or malformed', () => {
    expect(taskStatusesOf(undefined)).toEqual([...DEFAULT_TASK_STATUSES]);
    expect(taskStatusesOf({})).toEqual(['todo', 'in_progress', 'done']);
    expect(taskStatusesOf({ defaultTaskStatuses: 'x' })).toEqual(['todo', 'in_progress', 'done']);
    expect(taskStatusesOf({ defaultTaskStatuses: [] })).toEqual(['todo', 'in_progress', 'done']);
    expect(taskStatusesOf({ defaultTaskStatuses: [1, '', '  '] })).toEqual(['todo', 'in_progress', 'done']);
  });

  it('uses the configured list: trimmed, de-duplicated, ordered; first = initial, last = completion', () => {
    const s = taskStatusesOf({ defaultTaskStatuses: [' open ', 'review', 'open', 'shipped'] });
    expect(s).toEqual(['open', 'review', 'shipped']);
    expect(initialStatus(s)).toBe('open');
    expect(completionStatus(s)).toBe('shipped');
    expect(isKnownStatus(s, 'review')).toBe(true);
    expect(isKnownStatus(s, 'done')).toBe(false);
  });
});

describe('completionTransition', () => {
  const statuses = ['todo', 'in_progress', 'done'];
  const now = new Date('2026-12-21T10:00:00Z');
  const before = new Date('2026-12-01T00:00:00Z');

  it('sets completedAt when entering the completion status (and flags it once)', () => {
    expect(completionTransition(statuses, { status: 'in_progress', completedAt: null }, 'done', now)).toEqual({
      completedAt: now,
      completedNow: true,
    });
  });
  it('keeps completedAt when already completed', () => {
    expect(completionTransition(statuses, { status: 'done', completedAt: before }, 'done', now)).toEqual({
      completedAt: before,
      completedNow: false,
    });
  });
  it('clears completedAt when leaving the completion status', () => {
    expect(completionTransition(statuses, { status: 'done', completedAt: before }, 'todo', now)).toEqual({
      completedAt: null,
      completedNow: false,
    });
  });
  it('stays open between non-completion statuses', () => {
    expect(completionTransition(statuses, { status: 'todo', completedAt: null }, 'in_progress', now)).toEqual({
      completedAt: null,
      completedNow: false,
    });
  });
});

describe('isWithinProjectLimit', () => {
  it('null / undefined are unlimited', () => {
    expect(isWithinProjectLimit(null, 10_000)).toBe(true);
    expect(isWithinProjectLimit(undefined, 10_000)).toBe(true);
  });
  it('allows up to the limit, refuses beyond', () => {
    expect(isWithinProjectLimit(2, 0)).toBe(true);
    expect(isWithinProjectLimit(2, 1)).toBe(true);
    expect(isWithinProjectLimit(2, 2)).toBe(false);
    expect(isWithinProjectLimit(0, 0)).toBe(false);
    expect(isWithinProjectLimit(5, 3, 3)).toBe(false);
  });
});

describe('normalizeName', () => {
  it('trims and collapses whitespace', () => expect(normalizeName('  a   b \n c ')).toBe('a b c'));
});
