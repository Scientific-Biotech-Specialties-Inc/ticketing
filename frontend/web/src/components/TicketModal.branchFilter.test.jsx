import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import TicketModal from './TicketModal';

vi.mock('@/services/ticketService', () => {
  const options = {
    equipment_options: [],
    category_options: [
      { value: 3, label: 'Hardware', track: 'service', branch_ids: [] },
      { value: 4, label: 'Makati Network', track: 'it', branch_ids: ['sbsi-makati'] },
    ],
    machines: [],
    problem_categories: [],
    default_branch_id: 'sbsi-makati',
    effective_branch_id: 'sbsi-cebu',
  };
  return {
    getCachedTicketFormOptions: () => options,
    getTicketFormOptions: vi.fn().mockResolvedValue(options),
  };
});

describe('TicketModal category branch filter', () => {
  it('shows only categories visible to the employee branch', async () => {
    render(<MemoryRouter><TicketModal isOpen onClose={vi.fn()} onSubmit={vi.fn()} /></MemoryRouter>);
    const trigger = document.querySelector('[name="problem_category_ID"]');
    await waitFor(() => expect(trigger).not.toBeDisabled());
    fireEvent.click(trigger);

    expect(screen.getByRole('option', { name: 'Hardware' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Makati Network' })).not.toBeInTheDocument();
  });

  it('resets a draft category that is not available for this branch', async () => {
    render(
      <MemoryRouter>
        <TicketModal isOpen onClose={vi.fn()} onSubmit={vi.fn()} initialDraft={{ id: 9, title: 'Router Down', problem_category_ID: 4 }} />
      </MemoryRouter>
    );

    expect(await screen.findByText('Pick a category available for this branch.')).toBeInTheDocument();
  });
});
