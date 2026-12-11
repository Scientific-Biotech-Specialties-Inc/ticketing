import { describe, it, expect } from 'vitest';
import {
  isTransitionPossible,
  DEFAULT_STATE_MACHINE_TRANSITION_RULES,
} from './SuperAdminTicketConfig';

describe('transition matrix: structurally impossible transitions', () => {
  it('never lets an Open ticket be reassigned, resolved or reopened', () => {
    expect(isTransitionPossible('Open', 'Reassigned')).toBe(false);
    expect(isTransitionPossible('Open', 'Resolved')).toBe(false);
    expect(isTransitionPossible('Open', 'Reopened')).toBe(false);
  });

  it('keeps the legitimate sources of those targets', () => {
    expect(isTransitionPossible('Closed', 'Reopened')).toBe(true);
    expect(isTransitionPossible('Resolved', 'Reopened')).toBe(true);
    expect(isTransitionPossible('Assigned', 'Reassigned')).toBe(true);
    expect(isTransitionPossible('In Progress (Employee-owned)', 'Reassigned')).toBe(true);
    expect(isTransitionPossible('In Progress (CS-owned)', 'Resolved')).toBe(true);
    expect(isTransitionPossible('Escalated', 'Resolved')).toBe(true);
  });

  it('leaves every other target editable', () => {
    expect(isTransitionPossible('Open', 'Assigned')).toBe(true);
    expect(isTransitionPossible('Open', 'Closed')).toBe(true);
    expect(isTransitionPossible('Open', 'Escalated')).toBe(true);
  });

  it('blocks moves back to Open, orphaning holds, escalating finished work and late discards', () => {
    ['In Progress (CS-owned)', 'Assigned', 'Closed', 'Escalated'].forEach((from) => {
      expect(isTransitionPossible(from, 'Open')).toBe(false);
    });
    ['Resolved', 'Closed', 'Escalated'].forEach((from) => {
      expect(isTransitionPossible(from, 'On Hold/Pending')).toBe(false);
    });
    expect(isTransitionPossible('Open', 'On Hold/Pending')).toBe(true);
    expect(isTransitionPossible('Assigned', 'On Hold/Pending')).toBe(true);
    expect(isTransitionPossible('Resolved', 'Escalated')).toBe(false);
    expect(isTransitionPossible('Closed', 'Escalated')).toBe(false);
    expect(isTransitionPossible('Closed', 'Assigned')).toBe(false);
    expect(isTransitionPossible('Closed', 'In Progress (Employee-owned)')).toBe(false);
  });

  it('allows discard (Cancelled) only before an employee is delegated', () => {
    expect(isTransitionPossible('Open', 'Cancelled')).toBe(true);
    expect(isTransitionPossible('In Progress (CS-owned)', 'Cancelled')).toBe(true);
    ['Assigned', 'Reassigned', 'In Progress (Employee-owned)', 'On Hold/Pending', 'Escalated', 'Resolved', 'Closed'].forEach((from) => {
      expect(isTransitionPossible(from, 'Cancelled'), from).toBe(false);
    });
  });

  it('agrees with the default rules (no default transition is impossible)', () => {
    Object.entries(DEFAULT_STATE_MACHINE_TRANSITION_RULES).forEach(([source, rule]) => {
      (rule.allowed || []).forEach((target) => {
        expect(isTransitionPossible(source, target), `${source} -> ${target}`).toBe(true);
      });
    });
  });
});
