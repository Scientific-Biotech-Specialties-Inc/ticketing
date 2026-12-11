import { describe, it, expect, vi } from 'vitest';

vi.mock('@/auth/tokenStore', () => ({ default: { getToken: () => null } }));

import { getTicketEmployees, getRatedEmployees } from './mockFeedbackData';

const assignees = [
  { id: 1, name: 'Ana Accepted', department: 'Service', assignment_status: 'accepted' },
  { id: 2, name: 'Ben Pending', department: 'Service', assignment_status: 'assigned' },
];

describe('feedback personnel', () => {
  it('rates only the people ticket-service lists, not every assignee', () => {
    const ticket = {
      assigned_employees: assignees,
      feedback_personnel: [{ id: 1, name: 'Ana Accepted', department: 'Service', jobTitle: 'Service' }],
      feedback_resolved_by_cs_only: false,
    };
    expect(getTicketEmployees(ticket).map((e) => e.id)).toEqual([1]);
  });

  it('rates the Customer Service agent when CS resolved the ticket alone', () => {
    const ticket = {
      assigned_employees: [],
      feedback_personnel: [{ id: 9, name: 'Cara CS', department: 'Customer Service', jobTitle: 'Customer Service' }],
      feedback_resolved_by_cs_only: true,
    };
    expect(getTicketEmployees(ticket)).toEqual([
      { id: 9, name: 'Cara CS', jobTitle: 'Customer Service', department: 'Customer Service' },
    ]);
  });

  it('falls back to the assignees on an older payload without feedback_personnel', () => {
    expect(getTicketEmployees({ assigned_employees: assignees }).map((e) => e.id)).toEqual([1, 2]);
  });

  it('shows submitted feedback for whoever was actually rated', () => {
    const ticket = {
      assigned_employees: assignees,
      feedback_personnel: [{ id: 1, name: 'Ana Accepted', department: 'Service' }],
    };
    expect(getRatedEmployees(ticket, { ratings: { 2: 4 } }).map((e) => e.id)).toEqual([2]);
    expect(getRatedEmployees(ticket, { ratings: {} }).map((e) => e.id)).toEqual([1]);
  });
});
