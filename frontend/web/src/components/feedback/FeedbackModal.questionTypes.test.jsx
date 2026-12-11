import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FeedbackModal from './FeedbackModal';
import * as configurationService from '@/services/configurationService';

vi.mock('@/services/configurationService', () => ({
  getCategoryFeedbackQuestions: vi.fn(),
}));

vi.mock('@/data/mockFeedbackData', () => ({
  getTicketEmployees: vi.fn(() => [
    { id: 101, name: 'Alex Rivera', jobTitle: 'Support Engineer', department: 'Technical Support' },
  ]),
  getEmployeeById: vi.fn(() => null),
  saveFeedback: vi.fn(() => Promise.resolve({ submitted: true })),
  updateFeedback: vi.fn(() => Promise.resolve({ submitted: true })),
  feedbackTicketId: vi.fn((ticket) => ticket?.ticket_ID ?? ticket?.id),
}));

const ticket = { id: 'TKT-0882', ticket_ID: 882, title: 'Analyzer', status: 'Closed', category: 'Hardware' };

describe('FeedbackModal category question types', () => {
  beforeEach(() => {
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue({
      category: 'Hardware',
      master_enabled: true,
      category_enabled: true,
      questions: [
        { id: 1, text: 'Was the issue fixed on the first visit?', responseType: 'Yes / No', options: ['Yes', 'No'] },
        { id: 2, text: 'Which areas were handled well?', responseType: 'Checkbox', options: ['Speed', 'Courtesy'] },
      ],
    });
  });

  it('shows Yes and No choices for a Yes / No question and marks the picked one', async () => {
    render(<FeedbackModal ticket={ticket} onClose={() => {}} />);

    expect(await screen.findByText('Was the issue fixed on the first visit?')).toBeInTheDocument();
    const yes = screen.getByRole('button', { name: 'Yes' });
    const no = screen.getByRole('button', { name: 'No' });

    fireEvent.click(yes);
    expect(yes).toHaveAttribute('aria-pressed', 'true');
    expect(no).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows a checkbox per option for a Checkbox question', async () => {
    render(<FeedbackModal ticket={ticket} onClose={() => {}} />);

    expect(await screen.findByText('Which areas were handled well?')).toBeInTheDocument();
    const speed = screen.getByRole('checkbox', { name: 'Speed' });
    fireEvent.click(speed);
    expect(speed).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Courtesy' })).not.toBeChecked();
  });
});
