import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import EscalationRowActions, { escalationRowFlags } from './EscalationRowActions';
import { acknowledgeEscalation, escalateTicketToBranchAdmin } from '@/services/ticketService';

const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));
vi.mock('@/services/ticketService', () => ({
  acknowledgeEscalation: vi.fn(),
  escalateTicketToBranchAdmin: vi.fn(),
}));

const ticket = (overrides = {}) => ({
  ticket_ID: 42,
  id: 'TCK-0042',
  title: 'Printer down',
  can_escalate_to_branch_admin: true,
  escalated_to_branch_admin: false,
  escalation_timer: { state: 'running' },
  ...overrides,
});

describe('escalationRowFlags', () => {
  it('offers acknowledge only while the countdown is open', () => {
    expect(escalationRowFlags(ticket()).canAcknowledge).toBe(true);
    expect(escalationRowFlags(ticket({ escalation_timer: { state: 'paused' } })).canAcknowledge).toBe(true);
    expect(escalationRowFlags(ticket({ escalation_timer: { state: 'stopped' } })).canAcknowledge).toBe(false);
    expect(escalationRowFlags(ticket({ escalation_timer: null })).canAcknowledge).toBe(false);
    expect(escalationRowFlags(ticket({ can_escalate_to_branch_admin: false })).canAcknowledge).toBe(false);
  });
});

describe('EscalationRowActions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders nothing for a ticket the viewer cannot act on', () => {
    const { container } = render(
      <EscalationRowActions ticket={ticket({ can_escalate_to_branch_admin: false, escalation_timer: null })} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows no badge or button once the ticket moved up to the branch admin', () => {
    const { container } = render(
      <EscalationRowActions ticket={ticket({ can_escalate_to_branch_admin: false, escalated_to_branch_admin: true, escalation_timer: null })} />
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('With Branch Admin')).not.toBeInTheDocument();
  });

  it('hides Acknowledge in escalateOnly mode but keeps Escalate', () => {
    render(<EscalationRowActions ticket={ticket()} escalateOnly />);
    expect(screen.getByRole('button', { name: /^escalate$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /acknowledge/i })).not.toBeInTheDocument();
  });

  it('hides Escalate in acknowledgeOnly mode but keeps Acknowledge', () => {
    render(<EscalationRowActions ticket={ticket()} acknowledgeOnly />);
    expect(screen.queryByRole('button', { name: /^escalate/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /acknowledge/i })).toBeInTheDocument();
  });

  it('renders nothing in acknowledgeOnly mode when only Escalate would apply', () => {
    const { container } = render(
      <EscalationRowActions
        ticket={ticket({ can_escalate_to_branch_admin: false, no_branch_admin: true, escalation_timer: null })}
        acknowledgeOnly
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a disabled Escalate when the branch has no branch admin', () => {
    render(
      <EscalationRowActions ticket={ticket({ can_escalate_to_branch_admin: false, no_branch_admin: true, escalation_timer: null })} />
    );
    const button = screen.getByRole('button', { name: /no branch admin/i });
    expect(button).toBeDisabled();
    expect(screen.queryByRole('button', { name: /acknowledge/i })).not.toBeInTheDocument();
  });

  it('acknowledges the countdown and reloads the list', async () => {
    acknowledgeEscalation.mockResolvedValue({});
    const onChanged = vi.fn();
    render(<EscalationRowActions ticket={ticket()} onChanged={onChanged} />);

    fireEvent.click(screen.getByRole('button', { name: /acknowledge/i }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(acknowledgeEscalation).toHaveBeenCalledWith(42);
    expect(toast.success).toHaveBeenCalled();
  });

  it('shows the server message when acknowledging fails', async () => {
    acknowledgeEscalation.mockRejectedValue({ response: { data: { message: 'Already acknowledged.' } } });
    render(<EscalationRowActions ticket={ticket()} onChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /acknowledge/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Already acknowledged.'));
  });

  it('escalates to the branch admin with a reason, without the click reaching the row', async () => {
    escalateTicketToBranchAdmin.mockResolvedValue({});
    const onChanged = vi.fn();
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <EscalationRowActions ticket={ticket()} onChanged={onChanged} />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: /^escalate$/i }));
    fireEvent.change(await screen.findByLabelText(/^Reason/), { target: { value: 'Key account needs branch approval.' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^escalate$/i }));

    await waitFor(() => expect(escalateTicketToBranchAdmin).toHaveBeenCalledWith(42, 'Key account needs branch approval.'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onRowClick).not.toHaveBeenCalled();
  });
});
