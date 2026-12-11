import { describe, it, expect } from 'vitest';
import { getStepIndex, heldFromStatusIdFor } from './ticketModalUtils';

describe('getStepIndex for On Hold tickets', () => {
  it('stays on Submitted when held from Open (e.g. a ticket a team lead returned to CS)', () => {
    expect(getStepIndex('On Hold', false, 1)).toBe(0);
  });

  it('shows Assigned when held from Pending Assignment', () => {
    expect(getStepIndex('On Hold', true, 10)).toBe(1);
  });

  it('shows In Progress when held from In Progress', () => {
    expect(getStepIndex('On Hold', true, 2)).toBe(2);
  });

  it('falls back to In Progress when the held from status is unknown', () => {
    expect(getStepIndex('On Hold', false, null)).toBe(2);
  });

  it('matches the step the ticket resumes to', () => {
    expect(getStepIndex('Open', false)).toBe(getStepIndex('On Hold', false, heldFromStatusIdFor('Open')));
  });
});
