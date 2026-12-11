import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TicketStatusBadge from './TicketStatusBadge';

const ticket = { status: 'In Progress', ticket_status_ID: 2, in_progress_owner: 'cs', reopened_awaiting_cs: true };

describe('TicketStatusBadge reopened label', () => {
  it('reads Reopened on customer screens', () => {
    render(<TicketStatusBadge ticket={ticket} showReopened />);
    expect(screen.getByTestId('ticket-status-badge-reopened')).toHaveTextContent('Reopened');
  });

  it('keeps the system status everywhere else', () => {
    render(<TicketStatusBadge ticket={ticket} />);
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(screen.queryByText('Reopened')).not.toBeInTheDocument();
  });

  it('keeps In Progress once the ticket is assigned again', () => {
    render(<TicketStatusBadge ticket={{ ...ticket, reopened_awaiting_cs: false }} showReopened />);
    expect(screen.getByText('In Progress')).toBeInTheDocument();
  });
});
