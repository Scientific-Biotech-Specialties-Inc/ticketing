import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProofCompletionModal from './ProofCompletionModal';
import * as ticketService from '@/services/ticketService';

vi.mock('@/hooks/useMaxFileCount', () => ({ default: () => 5 }));

// Re-uploading proof after a CS rejection: when the superadmin Transition Matrix blocks
// In Progress (Employee-owned) -> Resolved, the employee must see a blocking notice,
// not a silent failure, and the proof form must stay open with their files.
describe('ProofCompletionModal re-upload blocked by the Transition Matrix', () => {
  const rejectedTicket = {
    id: 'TKT-0035',
    ticket_ID: 35,
    title: 'Centrifuge Motor Overheating',
    status: 'In Progress',
    proofRejected: true,
    rejectionReason: 'Missing calibration sheet.',
  };

  const blockedError = {
    response: {
      status: 422,
      data: {
        code: 'INVALID_TICKET_TRANSITION',
        message: "Transition from 'In Progress (Employee-owned)' to 'Resolved' is not permitted.",
        from_status: 'In Progress (Employee-owned)',
        to_status: 'Resolved',
      },
    },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const submitProof = async () => {
    const onClose = vi.fn();
    const { container } = render(
      <MemoryRouter>
        <ProofCompletionModal ticket={rejectedTicket} onClose={onClose} onStatusChange={vi.fn()} />
      </MemoryRouter>
    );
    const file = new File(['proof'], 'calibration.pdf', { type: 'application/pdf' });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.change(container.querySelector('textarea'), { target: { value: 'Added calibration sheet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, Upload Proof' }));
    return { onClose };
  };

  it('shows the blocked notice naming the Resolved transition', async () => {
    vi.spyOn(ticketService, 'updateEmployeeTicket').mockRejectedValue(blockedError);
    await submitProof();

    expect(await screen.findByText('Resolved Status Blocked')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(
      'The Resolved status has been blocked by the Super Admin, so your changes were not saved. Please contact your Super Admin for assistance.'
    )).toBeInTheDocument();
  });

  it('keeps the proof form open with the file after the notice is dismissed', async () => {
    vi.spyOn(ticketService, 'updateEmployeeTicket').mockRejectedValue(blockedError);
    const { onClose } = await submitProof();

    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));

    await waitFor(() => expect(screen.queryByText('Resolved Status Blocked')).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('calibration.pdf')).toBeInTheDocument();
  });

  it('shows a modal with the server reason for other failures', async () => {
    vi.spyOn(ticketService, 'updateEmployeeTicket').mockRejectedValue({
      response: { status: 500, data: { message: 'Attachment service is unavailable.' } },
    });
    await submitProof();

    expect(await screen.findByText('Could Not Save')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Attachment service is unavailable. Nothing was saved.')).toBeInTheDocument();
    expect(screen.queryByText('Resolved Status Blocked')).not.toBeInTheDocument();
  });

  it('shows a modal when a proof file fails the security scan', async () => {
    vi.spyOn(ticketService, 'updateEmployeeTicket').mockRejectedValue({
      response: { status: 422, data: { virus_detected: true } },
    });
    await submitProof();

    expect(await screen.findByText('File Failed Security Scan')).toBeInTheDocument();
  });

  it('shows a modal when the server cannot be reached', async () => {
    vi.spyOn(ticketService, 'updateEmployeeTicket').mockRejectedValue(new Error('Network Error'));
    await submitProof();

    expect(await screen.findByText('Connection Problem')).toBeInTheDocument();
  });
});

describe('ProofCompletionModal internal ticket confirmation and auto-close', () => {
  const internalTicket = {
    id: 'TKT-0099',
    ticket_ID: 99,
    title: '[Internal] Printer Setup',
    status: 'In Progress',
    is_internal: true,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('asks for confirmation before uploading and closes the modal after an internal proof upload succeeds', async () => {
    const spy = vi.spyOn(ticketService, 'updateEmployeeTicket').mockResolvedValue({ data: { status: 'Closed' } });
    const onClose = vi.fn();
    const onStatusChange = vi.fn();

    const { container } = render(
      <MemoryRouter>
        <ProofCompletionModal ticket={internalTicket} onClose={onClose} onStatusChange={onStatusChange} />
      </MemoryRouter>
    );

    expect(screen.getByText('Upload Proof of Completion (Optional)')).toBeInTheDocument();

    const file = new File(['proof'], 'setup-photo.png', { type: 'image/png' });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.change(container.querySelector('textarea'), { target: { value: 'Printer configured and tested.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Confirm Proof Upload')).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Upload Proof' }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0][1].get('status')).toBe('Closed');
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('TKT-0099', 'Closed'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('still sends customer ticket proof to Pending Evaluation for CS review', async () => {
    const spy = vi.spyOn(ticketService, 'updateEmployeeTicket').mockResolvedValue({ data: {} });
    const onStatusChange = vi.fn();
    const customerTicket = { id: 'TKT-0100', ticket_ID: 100, title: 'Analyzer error', status: 'In Progress', is_internal: false };

    const { container } = render(
      <MemoryRouter>
        <ProofCompletionModal ticket={customerTicket} onClose={vi.fn()} onStatusChange={onStatusChange} />
      </MemoryRouter>
    );

    const file = new File(['proof'], 'report.pdf', { type: 'application/pdf' });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.change(container.querySelector('textarea'), { target: { value: 'Replaced the probe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, Upload Proof' }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0][1].get('status')).toBe('Pending Evaluation');
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('TKT-0100', 'Pending Evaluation'));
  });
});
