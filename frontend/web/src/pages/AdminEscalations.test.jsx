import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminEscalations from './AdminEscalations';
import {
  closeTicket,
  getAdminEscalations,
  returnAdminEscalation,
} from '@/services/ticketService';

const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { email: 'bea@example.com', role: 'admin' } }) }));
vi.mock('@/services/ticketService', () => ({
  ADMIN_ESCALATIONS_CHANGED: 'admin-escalations:changed',
  getAdminEscalations: vi.fn(),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  assignTicketToEmployees: vi.fn(),
  closeTicket: vi.fn(),
  returnAdminEscalation: vi.fn(),
}));
// The shared modals have their own tests; stand ins keep these tests on this page.
vi.mock('@/components/CSModals', () => ({
  AssignModal: ({ ticket, onClose }) => (
    <div role="dialog" aria-label="Assign">
      Assign {ticket.id}
      <button type="button" onClick={onClose}>Close assign</button>
    </div>
  ),
  ResolveRemarksDialog: ({ onConfirm }) => (
    <div role="dialog" aria-label="Resolve">
      <button type="button" onClick={() => onConfirm('Replaced the unit.')}>Confirm resolve</button>
    </div>
  ),
}));
// Stand in for the ticket modal: like the real one it shows the assign button (onAssign/assignLabel)
// and the extra footer actions it is given.
vi.mock('@/components/CustomerTicketDetailModal', () => ({
  default: ({ ticket, onAssign, assignLabel, extraActions }) => (
    <div role="dialog" aria-label="Ticket details">
      Details {ticket.id}
      {extraActions}
      {onAssign && <button type="button" onClick={() => onAssign(ticket)}>{assignLabel}</button>}
    </div>
  ),
}));
vi.mock('@/components/sla/SlaStatusBadge', () => ({ default: () => <span>SLA</span> }));

const openTicket = (overrides = {}) => ({
  ticket_ID: 42,
  id: 'TCK-0042',
  title: 'Printer down',
  customer: 'Metro Hospital',
  priority: 'High',
  status: 'Escalated',
  escalated_by: 'Lea Lead',
  escalated_automatically: false,
  escalated_at: '2026-11-30T08:00:00Z',
  escalation_reason: 'Needs branch approval',
  team_leads: [{ id: 2, name: 'Lea Lead' }],
  escalated_by_cs: { id: 1, name: 'Cas Service' },
  assignees: [{ id: 3, name: 'Eli Eng', department: 'Service' }],
  departments: ['Service'],
  is_open: true,
  can_act: true,
  can_return_to_team_lead: true,
  can_return_to_cs: true,
  returned: null,
  ...overrides,
});

const renderPage = (path = '/admin/escalations') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AdminEscalations />
    </MemoryRouter>
  );

// Opens the escalation's single modal and picks an item from its "More actions" menu.
async function chooseMoreAction(itemName) {
  fireEvent.click(await screen.findByTestId('admin-escalation-manage'));
  const modal = await screen.findByRole('dialog', { name: 'Ticket details' });
  const trigger = within(modal).getByTestId('admin-more-actions');
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('menuitem', { name: itemName }));
}

describe('AdminEscalations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAdminEscalations.mockImplementation((tab) => Promise.resolve(
      tab === 'handled'
        ? {
          open_count: 1,
          tickets: [openTicket({
            ticket_ID: 43, id: 'TCK-0043', is_open: false, can_act: false,
            returned: { target: 'team_lead', note: 'Handle it in your team first.', to: ['Lea Lead'] },
          })],
        }
        : { open_count: 1, tickets: [openTicket()] }
    ));
  });

  it('lists the escalations the branch admin holds, with who escalated it and the trail', async () => {
    renderPage();

    const row = (await screen.findByText('TCK-0042')).closest('tr');
    expect(within(row).getByText('By Lea Lead', { exact: false })).toBeInTheDocument();
    expect(within(row).getByText('Needs branch approval')).toBeInTheDocument();
    expect(within(row).getByTestId('escalation-trail')).toHaveTextContent('CS: Cas Service');
    expect(within(row).getByTestId('escalation-trail')).toHaveTextContent('Team Lead: Lea Lead');
    // One Manage button per row; the actions live in the ticket modal.
    expect(within(row).getByRole('button', { name: /manage/i })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /send back|resolve|reassign/i })).not.toBeInTheDocument();
    expect(getAdminEscalations).toHaveBeenCalledWith('open');
  });

  it('opens one modal with Reassign and a More actions menu (Send Back, Resolve)', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('admin-escalation-manage'));

    const modal = await screen.findByRole('dialog', { name: 'Ticket details' });
    const trigger = within(modal).getByTestId('admin-more-actions');
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(trigger);
    expect(await screen.findByRole('menuitem', { name: /send back/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /resolve ticket/i })).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: 'Reassign' }));
    expect(await screen.findByRole('dialog', { name: 'Assign' })).toHaveTextContent('TCK-0042');
  });

  it('shows what happened on the Handled tab, without actions', async () => {
    renderPage();
    await screen.findByText('TCK-0042');

    fireEvent.click(screen.getByTestId('escalations-tab-handled'));

    const row = (await screen.findByText('TCK-0043')).closest('tr');
    expect(within(row).getByText('Returned to Team Lead')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /send back/i })).not.toBeInTheDocument();
  });

  it('sends a ticket back to CS with a note', async () => {
    returnAdminEscalation.mockResolvedValue({ target: 'cs' });
    renderPage();
    await chooseMoreAction(/send back/i);

    const dialog = await screen.findByRole('dialog', { name: /send back/i });
    fireEvent.click(within(dialog).getByLabelText(/customer service/i));
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'Customer needs a call back first.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^send back$/i }));

    await waitFor(() => expect(returnAdminEscalation).toHaveBeenCalledWith(42, 'cs', 'Customer needs a call back first.'));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(getAdminEscalations).toHaveBeenCalledTimes(2);
  });

  it('refuses a short note and offers no team lead when none is active', async () => {
    getAdminEscalations.mockResolvedValue({ open_count: 1, tickets: [openTicket({ can_return_to_team_lead: false })] });
    renderPage();
    await chooseMoreAction(/send back/i);

    const dialog = await screen.findByRole('dialog', { name: /send back/i });
    expect(within(dialog).getByLabelText(/team lead/i)).toBeDisabled();
    expect(within(dialog).getByLabelText(/customer service/i)).toBeChecked();
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'short' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^send back$/i }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('at least 10 characters');
    expect(returnAdminEscalation).not.toHaveBeenCalled();
  });

  it('resolves a ticket with remarks', async () => {
    closeTicket.mockResolvedValue({});
    renderPage();
    await chooseMoreAction(/resolve ticket/i);
    fireEvent.click(await screen.findByRole('button', { name: /confirm resolve/i }));

    await waitFor(() => expect(closeTicket).toHaveBeenCalledWith(42, 'Replaced the unit.'));
  });

  it('opens the ticket named in a notification link', async () => {
    renderPage('/admin/escalations?ticket=42');

    expect(await screen.findByRole('dialog', { name: 'Ticket details' })).toHaveTextContent('TCK-0042');
  });

  it('shows the empty state when nothing waits on the admin', async () => {
    getAdminEscalations.mockResolvedValue({ open_count: 0, tickets: [] });
    renderPage();

    expect(await screen.findByText('No open escalations')).toBeInTheDocument();
  });
});
