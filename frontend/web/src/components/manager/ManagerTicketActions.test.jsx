import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ManagerTicketActions, { managerTicketActionFlags } from './ManagerTicketActions';
import { closeTicket, holdTicket, resumeTicket, takeOverTicket, acknowledgeEscalation } from '@/services/ticketService';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { emp_id: 9, role: 'service_manager' } }) }));
vi.mock('@/services/customStatusService', () => ({
  ticketMatrixState: () => 'In Progress (Employee-owned)',
  getCustomStatuses: vi.fn(() => Promise.resolve([])),
  listCustomStatuses: vi.fn(() => Promise.resolve([])),
  allowedCustomStatuses: vi.fn(() => Promise.resolve([])),
}));
vi.mock('@/services/ticketService', () => ({
  acknowledgeEscalation: vi.fn(() => Promise.resolve({})),
  closeTicket: vi.fn(() => Promise.resolve({})),
  holdTicket: vi.fn(() => Promise.resolve({})),
  resumeTicket: vi.fn(() => Promise.resolve({})),
  takeOverTicket: vi.fn(() => Promise.resolve({})),
  escalateTicketToBranchAdmin: vi.fn(() => Promise.resolve({})),
}));
vi.mock('@/components/employee/HoldRequestModal', () => ({
  default: ({ isOpen, ticket: t, onSubmitted }) => (
    isOpen ? (
      <div data-testid="mock-hold-request-modal">
        <span>Hold {t?.id}</span>
        <button type="button" onClick={() => onSubmitted?.({ id: 99 })}>Submit Hold</button>
      </div>
    ) : null
  ),
}));

const ticket = (overrides = {}) => ({
  ticket_ID: 31,
  id: 'TCK-0031',
  title: 'Infusion pump alarm',
  status: 'Escalated',
  can_escalate_to_branch_admin: false,
  escalation_timer: null,
  can_hold: false,
  can_resume: false,
  can_close: false,
  can_take_over: false,
  ...overrides,
});

const openMenu = () =>
  fireEvent.pointerDown(screen.getByTestId('manager-more-actions'), { button: 0, ctrlKey: false, pointerType: 'mouse' });

// The team lead's ticket modal actions: one More actions menu, Take over, and a confirmation for each.
describe('ManagerTicketActions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders nothing when the team lead has no action on the ticket', () => {
    const { container } = render(<ManagerTicketActions ticket={ticket()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('maps the payload flags', () => {
    expect(managerTicketActionFlags(ticket({ can_close: true, can_take_over: true }))).toMatchObject({
      canClose: true, canTakeOver: true, canHold: false, canResume: false, canEscalate: false,
    });
  });

  it('lists only the allowed actions in More actions', async () => {
    render(<ManagerTicketActions ticket={ticket({ can_close: true, can_escalate_to_branch_admin: true })} />);
    openMenu();

    expect(await screen.findByTestId('manager-action-close')).toHaveTextContent('Close Ticket');
    expect(screen.getByTestId('manager-action-escalate')).toBeInTheDocument();
    expect(screen.queryByTestId('manager-action-hold')).not.toBeInTheDocument();
    expect(screen.queryByTestId('manager-action-resume')).not.toBeInTheDocument();
  });

  it('closes only after remarks are confirmed', async () => {
    const onDone = vi.fn();
    render(<ManagerTicketActions ticket={ticket({ can_close: true })} onDone={onDone} />);
    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-close'));

    expect(closeTicket).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByPlaceholderText('Explain how this ticket was resolved...'), {
      target: { value: 'Replaced the sensor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Resolve' }));

    await waitFor(() => expect(closeTicket).toHaveBeenCalledWith(31, 'Replaced the sensor'));
    expect(onDone).toHaveBeenCalledWith('TCK-0031 was closed.');
  });

  it('keeps the close dialog open with the server message when closing is refused', async () => {
    closeTicket.mockRejectedValueOnce({ response: { data: { message: 'Only Customer Service or the supervising team lead can close this ticket.' } } });
    render(<ManagerTicketActions ticket={ticket({ can_close: true })} />);
    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-close'));
    fireEvent.change(await screen.findByPlaceholderText('Explain how this ticket was resolved...'), {
      target: { value: 'Replaced the sensor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Resolve' }));

    expect(await screen.findByText('Only Customer Service or the supervising team lead can close this ticket.')).toBeInTheDocument();
  });

  it('takes over an escalated ticket after confirmation', async () => {
    const onDone = vi.fn();
    render(<ManagerTicketActions ticket={ticket({ can_take_over: true })} onDone={onDone} />);

    fireEvent.click(screen.getByTestId('manager-action-take-over'));
    expect(takeOverTicket).not.toHaveBeenCalled();
    expect(await screen.findByText('Take over this ticket?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));

    await waitFor(() => expect(takeOverTicket).toHaveBeenCalledWith(31));
    expect(onDone).toHaveBeenCalledWith(expect.stringContaining('You took over TCK-0031'));
  });

  it('resumes a held ticket after confirmation', async () => {
    render(<ManagerTicketActions ticket={ticket({ status: 'On Hold', can_resume: true })} onDone={vi.fn()} />);
    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-resume'));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(resumeTicket).toHaveBeenCalledWith(31));
  });

  it('acknowledges the escalation countdown after confirmation', async () => {
    render(
      <ManagerTicketActions
        ticket={ticket({ can_escalate_to_branch_admin: true, escalation_timer: { state: 'running' } })}
        onDone={vi.fn()}
      />
    );
    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-acknowledge'));
    fireEvent.click(await screen.findByRole('button', { name: 'Acknowledge' }));

    await waitFor(() => expect(acknowledgeEscalation).toHaveBeenCalledWith(31));
  });

  it('reports a refused action through onError', async () => {
    holdTicket.mockRejectedValueOnce({ response: { data: { message: 'Only the supervising team lead can put a ticket on hold.' } } });
    resumeTicket.mockRejectedValueOnce({ response: { data: { message: 'Resume refused.' } } });
    const onError = vi.fn();
    render(<ManagerTicketActions ticket={ticket({ status: 'On Hold', can_resume: true })} onError={onError} />);
    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-resume'));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith('Resume refused.'));
  });

  it('puts Resolve and On Hold for the team lead’s own ticket inside More actions', async () => {
    const onResolve = vi.fn();
    const onDone = vi.fn();
    const own = ticket({ status: 'In Progress' });
    render(<ManagerTicketActions ticket={own} onResolve={onResolve} onDone={onDone} />);

    expect(screen.queryByRole('button', { name: /^Resolve$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^On Hold$/i })).not.toBeInTheDocument();

    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-request-hold'));
    expect(screen.getByTestId('mock-hold-request-modal')).toHaveTextContent('Hold TCK-0031');
    fireEvent.click(screen.getByText('Submit Hold'));
    expect(onDone).toHaveBeenCalledWith(expect.stringContaining('On Hold request sent for TCK-0031'));

    openMenu();
    fireEvent.click(await screen.findByTestId('manager-action-resolve'));
    expect(onResolve).toHaveBeenCalledWith(own);
  });

  it('disables Resolve and offers Resume on the team lead’s own On Hold ticket', async () => {
    render(<ManagerTicketActions ticket={ticket({ status: 'On Hold' })} onResolve={vi.fn()} onDone={vi.fn()} />);
    openMenu();

    expect(await screen.findByTestId('manager-action-resolve')).toHaveAttribute('data-disabled');
    expect(screen.queryByTestId('manager-action-request-hold')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('manager-action-resume'));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(resumeTicket).toHaveBeenCalledWith(31));
  });

  it('shows only the direct hold when the server grants it, not a second request item', async () => {
    render(<ManagerTicketActions ticket={ticket({ status: 'In Progress', can_hold: true })} onResolve={vi.fn()} />);
    openMenu();

    expect(await screen.findByTestId('manager-action-hold')).toBeInTheDocument();
    expect(screen.queryByTestId('manager-action-request-hold')).not.toBeInTheDocument();
  });

  it('is read only while the branch admin has the ticket', () => {
    render(
      <ManagerTicketActions
        ticket={ticket({ status: 'Escalated', escalated_to_branch_admin: true, can_close: true, can_take_over: true })}
        onResolve={vi.fn()}
      />
    );

    expect(screen.getByTestId('manager-with-branch-admin')).toHaveTextContent('With Branch Admin');
    expect(screen.queryByTestId('manager-more-actions')).toBeNull();
    expect(screen.queryByTestId('manager-action-take-over')).toBeNull();
  });

  it('shows Escalate greyed out with the reason when the branch has no branch admin', async () => {
    render(<ManagerTicketActions ticket={ticket({ status: 'In Progress', no_branch_admin: true })} onResolve={vi.fn()} />);
    openMenu();

    const item = await screen.findByTestId('manager-action-escalate');
    expect(item).toHaveAttribute('data-disabled');
    expect(item).toHaveAttribute('title', 'This branch has no branch admin to escalate to');
  });
});
