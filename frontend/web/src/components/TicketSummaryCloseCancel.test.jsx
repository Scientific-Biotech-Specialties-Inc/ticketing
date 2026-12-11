import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TicketSummary } from './CSModals';
import * as ticketService from '@/services/ticketService';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/cs/assigned', search: '', state: {} }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 5, emp_id: 5, name: 'CS Rep', role: 'Customer Support', department: 'Customer Service' },
  })),
}));

vi.mock('@/hooks/useLiveTicket', () => ({
  default: (ticket) => ({ ticket, refresh: vi.fn() }),
}));

vi.mock('@/services/messagingService', () => ({
  getTicketMessages: vi.fn(() => Promise.resolve([])),
}));

vi.mock('@/services/configurationService', () => ({
  getFeedbackFormStatus: vi.fn(() => Promise.resolve({ enabled: false })),
  getWindowConfiguration: vi.fn(() => Promise.resolve({ reopenEnabled: true, autoCloseEnabled: true })),
  getCachedWindowConfiguration: vi.fn(() => ({ reopenEnabled: true, autoCloseEnabled: true })),
}));

vi.mock('@/data/mockFeedbackData', () => ({
  feedbackTicketId: (t) => t?.ticket_ID ?? t?.ticket_id ?? t?.id,
  hasFeedbackBeenSubmitted: vi.fn(() => false),
  isFeedbackFormEnabled: vi.fn(() => false),
  fetchFeedbackForTicket: vi.fn(() => Promise.resolve(null)),
}));

vi.mock('./FilePreviewModal', () => ({
  default: ({ file }) => (file ? <div data-testid="file-preview-modal">{file.name}</div> : null),
}));

vi.mock('@/services/ticketService', () => ({
  updateEmployeeTicketOverride: vi.fn(() => Promise.resolve({})),
  holdTicket: vi.fn(() => Promise.resolve({})),
  resumeTicket: vi.fn(() => Promise.resolve({})),
  reclassifyTicket: vi.fn(() => Promise.resolve({})),
  getTicketFormOptions: vi.fn(() => Promise.resolve({ problem_categories: [], ticket_priorities: [] })),
  addInternalNote: vi.fn(() => Promise.resolve({})),
  getInternalNotes: vi.fn(() => Promise.resolve([])),
  sendTicketReminder: vi.fn(() => Promise.resolve({})),
  getEligibleEmployees: vi.fn(() => Promise.resolve([])),
  getAssignableEmployees: vi.fn(() => Promise.resolve([])),
  updateTicket: vi.fn(() => Promise.resolve({})),
  respondReassignment: vi.fn(() => Promise.resolve({})),
  recordProofView: vi.fn(() => Promise.resolve({ ok: true })),
  getAssignableDepartments: vi.fn(() => Promise.resolve([])),
  routeTicketToDepartment: vi.fn(() => Promise.resolve({})),
  departmentRoutingErrorMessage: vi.fn(() => ''),
  getTicketTimeline: vi.fn(() => Promise.resolve({ data: [], pagination: { current_page: 1, last_page: 1, total: 0 } })),
}));


// Close and Cancel in the Assigned modal follow the Transition Matrix (allowed_transitions),
// live in the "More actions" menu like the Incoming modal, and always ask for confirmation.
const openSummaryMenu = () =>
  fireEvent.pointerDown(screen.getByTestId('summary-more-actions'), { button: 0, ctrlKey: false, pointerType: 'mouse' });

const chooseSummaryAction = async (testId) => {
  openSummaryMenu();
  fireEvent.click(await screen.findByTestId(testId));
};

describe('TicketSummary close and cancel actions', () => {
  const inProgressTicket = {
    id: 'TKT-0500',
    ticket_ID: 500,
    title: 'Ventilator alarm fault',
    description: 'Alarm sounds intermittently',
    customer: 'Metro Hospital',
    category: 'Biomedical Equipment',
    priority: 'High',
    status: 'In Progress',
    is_internal: false,
    assigned: [{ id: 12, name: 'Tech One', department: 'Service', assignment_status: 'accepted' }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const renderSummary = (ticket, props = {}) => {
    const handlers = {
      onCloseTicket: vi.fn(() => Promise.resolve()),
      onCancelTicket: vi.fn(() => Promise.resolve()),
      onStatusUpdate: vi.fn(() => Promise.resolve()),
      onClose: vi.fn(),
      ...props,
    };
    render(
      <TicketSummary
        ticket={ticket}
        employees={[{ id: 12, name: 'Tech One', department: 'Service' }]}
        {...handlers}
      />
    );
    return handlers;
  };

  it('asks for confirmation before Resolve ticket closes an In Progress ticket', async () => {
    const { onCloseTicket } = renderSummary({ ...inProgressTicket, allowed_transitions: ['Closed', 'On Hold/Pending'] });

    fireEvent.click(screen.getByRole('button', { name: 'Resolve ticket' }));
    expect(onCloseTicket).not.toHaveBeenCalled();
    expect(await screen.findByText('Resolve this ticket?')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Explain how this ticket was resolved...'), {
      target: { value: 'Replaced the alarm board' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Resolve' }));

    await waitFor(() => expect(onCloseTicket).toHaveBeenCalledWith(
      expect.objectContaining({ ticket_ID: 500 }),
      'Replaced the alarm board'
    ));
  });

  it('offers Close in More actions on a breached ticket with no technician update', async () => {
    renderSummary({
      ...inProgressTicket,
      sla_status: 'Breached',
      updated_by_technician: false,
      allowed_transitions: ['Closed'],
    });

    expect(screen.queryByRole('button', { name: 'Resolve ticket' })).not.toBeInTheDocument();
    openSummaryMenu();
    expect(await screen.findByTestId('summary-close-ticket')).toHaveTextContent('Close Ticket');
  });

  it('hides Close and Cancel when the Transition Matrix does not allow them', () => {
    renderSummary({
      ...inProgressTicket,
      sla_status: 'Breached',
      updated_by_technician: false,
      allowed_transitions: ['On Hold/Pending'],
    });
    expect(screen.queryByTestId('summary-more-actions')).not.toBeInTheDocument();
  });

  it('requires a cancellation reason before cancelling', async () => {
    const { onCancelTicket } = renderSummary({ ...inProgressTicket, allowed_transitions: ['Closed', 'Cancelled'] });

    await chooseSummaryAction('summary-cancel-ticket');
    expect(await screen.findByText('Cancel this ticket?')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Yes, Cancel Ticket' });
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Raised in error'));
    fireEvent.click(confirm);

    await waitFor(() => expect(onCancelTicket).toHaveBeenCalledWith(
      expect.objectContaining({ ticket_ID: 500 }),
      'Raised in error'
    ));
  });

  it('shows the backend error when cancelling is refused', async () => {
    const onCancelTicket = vi.fn(() => Promise.reject({ response: { data: { message: 'Invalid transition to Cancelled.' } } }));
    renderSummary({ ...inProgressTicket, allowed_transitions: ['Cancelled'] }, { onCancelTicket });

    await chooseSummaryAction('summary-cancel-ticket');
    fireEvent.click(await screen.findByLabelText('Duplicate ticket'));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Cancel Ticket' }));

    expect(await screen.findByText('Invalid transition to Cancelled.')).toBeInTheDocument();
  });

  it('keeps Close disabled until every proof is viewed on a Pending Evaluation ticket', async () => {
    renderSummary({
      ...inProgressTicket,
      status: 'Pending Evaluation',
      sla_status: 'Breached',
      updated_by_technician: false,
      allowed_transitions: ['Closed'],
      proofAttachments: [
        { id: 901, name: 'report.pdf', url: '/api/attachments/901', file_type: 'application/pdf', size: 10, is_proof_of_completion: true },
      ],
    });

    openSummaryMenu();
    const closeItem = await screen.findByTestId('summary-close-ticket');
    expect(closeItem).toHaveAttribute('data-disabled');
  });
});
