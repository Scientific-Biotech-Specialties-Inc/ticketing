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

describe('TicketSummary proof file click unlocks resolve immediately', () => {
  const pendingEvalTicket = {
    id: 'TKT-0412',
    ticket_ID: 412,
    title: 'Analyzer Calibration Required',
    description: 'Needs calibration certificate',
    customer: 'Metro Hospital',
    category: 'Calibration',
    priority: 'High',
    status: 'Pending Evaluation',
    is_internal: false,
    assigned: [{ id: 12, name: 'Tech One', department: 'Service', assignment_status: 'accepted' }],
    proofAttachments: [
      {
        id: 901,
        name: 'calibration-report.pdf',
        url: '/api/attachments/901',
        file_type: 'application/pdf',
        size: 2048,
      },
    ],
    timeline: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('records proof view and enables Resolve buttons when CS clicks the proof file card in Details', async () => {
    render(
      <TicketSummary
        ticket={pendingEvalTicket}
        employees={[{ id: 12, name: 'Tech One', department: 'Service' }]}
        onClose={vi.fn()}
        onStatusUpdate={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /^View$/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Resolve ticket/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Resolve ticket/i })).toBeDisabled();

    fireEvent.click(screen.getByText('calibration-report.pdf'));

    await waitFor(() => {
      expect(ticketService.recordProofView).toHaveBeenCalledWith(412, 901);
    });

    expect(screen.getByText('All proof documents viewed')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Resolve ticket/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Resolve ticket' })).toBeEnabled();
  });

  it('opens proof preview when CS clicks the View button and enables the single Resolve ticket button', async () => {
    render(
      <TicketSummary
        ticket={pendingEvalTicket}
        employees={[{ id: 12, name: 'Tech One', department: 'Service' }]}
        onClose={vi.fn()}
        onStatusUpdate={vi.fn()}
      />
    );

    const resolveButtons = screen.getAllByRole('button', { name: /Resolve ticket/i });
    expect(resolveButtons).toHaveLength(1);
    expect(resolveButtons[0]).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /^View$/i }));

    await waitFor(() => {
      expect(ticketService.recordProofView).toHaveBeenCalledWith(412, 901);
    });

    expect(screen.getByTestId('file-preview-modal')).toHaveTextContent('calibration-report.pdf');
    expect(screen.getByRole('button', { name: 'Resolve ticket' })).toBeEnabled();
  });

  it('records proof view and enables Resolve buttons when CS clicks the proof file in the Files tab', async () => {
    render(
      <TicketSummary
        ticket={pendingEvalTicket}
        employees={[{ id: 12, name: 'Tech One', department: 'Service' }]}
        onClose={vi.fn()}
        onStatusUpdate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Files/i }));
    fireEvent.click(screen.getByText('calibration-report.pdf'));

    await waitFor(() => {
      expect(ticketService.recordProofView).toHaveBeenCalledWith(412, 901);
    });

    expect(screen.getByRole('button', { name: 'Resolve ticket' })).toBeEnabled();
  });

  it('displays both New / Current Proof and Previous / Rejected Proof(s) and only requires viewing current proofs', async () => {
    const ticketWithOldAndNewProofs = {
      ...pendingEvalTicket,
      proofAttachments: [
        { id: 901, name: 'old-rejected.pdf', url: '/storage/old.pdf', file_type: 'application/pdf', is_previous: true },
        { id: 902, name: 'new-fixed.pdf', url: '/storage/new.pdf', file_type: 'application/pdf', is_previous: false },
      ],
    };

    render(
      <TicketSummary
        ticket={ticketWithOldAndNewProofs}
        employees={[{ id: 12, name: 'Tech One', department: 'Service' }]}
        onClose={vi.fn()}
        onStatusUpdate={vi.fn()}
      />
    );

    expect(screen.getByText('New / Current Proof')).toBeInTheDocument();
    expect(screen.getByText('Previous / Rejected Proof(s)')).toBeInTheDocument();
    expect(screen.getByText('old-rejected.pdf')).toBeInTheDocument();
    expect(screen.getByText('new-fixed.pdf')).toBeInTheDocument();
    expect(screen.getByText('0 of 1 proof document viewed')).toBeInTheDocument();

    fireEvent.click(screen.getByText('new-fixed.pdf'));

    await waitFor(() => {
      expect(ticketService.recordProofView).toHaveBeenCalledWith(412, 902);
    });

    expect(screen.getByText('All proof documents viewed')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Resolve ticket/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Resolve ticket' })).toBeEnabled();
  });
});
