import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TicketModal from './TicketModal';
import { deleteTicketDraft, saveTicketDraft } from '@/services/ticketService';

vi.mock('@/services/ticketService', () => {
  const options = {
    equipment_options: [],
    category_options: [{ value: 3, label: 'Hardware', track: 'service' }],
    machines: [],
    problem_categories: [],
  };
  return {
    getCachedTicketFormOptions: () => options,
    getTicketFormOptions: vi.fn().mockResolvedValue(options),
    saveTicketDraft: vi.fn(),
    deleteTicketDraft: vi.fn(),
  };
});

const renderStaffModal = (props = {}) => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={['/employee/my-tickets']}>
      <TicketModal isOpen departmentFromCategory freeTextEquipment onClose={onClose} onSubmit={onSubmit} {...props} />
    </MemoryRouter>
  );
  return { onSubmit, onClose };
};

describe('TicketModal staff drafts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves the typed equipment name and the attached files with the draft', async () => {
    saveTicketDraft.mockResolvedValue({ draft: { id: 1 } });
    const { onClose } = renderStaffModal();
    const file = new File(['x'], 'error.png', { type: 'image/png' });

    const save = screen.getByRole('button', { name: 'Save as Draft' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.change(document.querySelector('[name="equipment_name"]'), { target: { value: 'HP LaserJet' } });
    fireEvent.change(document.getElementById('ticket-modal-file-upload'), { target: { files: [file] } });
    fireEvent.click(save);
    expect(await screen.findByText('Save Ticket as Draft?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saveTicketDraft).toHaveBeenCalledWith(
      expect.objectContaining({ equipment_name: 'HP LaserJet', attachments: [file] })
    );
  });

  it('continues a draft, submits its saved attachment, then removes the draft', async () => {
    const { onSubmit } = renderStaffModal({
      initialDraft: {
        id: 8,
        title: 'Office Printer Jam',
        equipment_name: 'HP LaserJet',
        problem_category_ID: 3,
        description: 'The printer on floor two jams every time we print.',
        attachments: [{ id: 41, name: 'error.png', file_size: 2048 }],
      },
    });

    expect(screen.getByText('error.png')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Submit Ticket' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    const confirmBtns = await screen.findAllByRole('button', { name: 'Submit Ticket' });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => expect(deleteTicketDraft).toHaveBeenCalledWith(8));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: 8, equipment_name: 'HP LaserJet', attachments: [41] })
    );
  });

  it('asks for confirmation before discarding unsaved changes when Cancel is clicked', async () => {
    const { onClose } = renderStaffModal();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText('Cancel Ticket Creation?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Cancel Ticket Creation?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
