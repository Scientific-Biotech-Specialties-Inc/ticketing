import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import TicketFeedbackSection from './TicketFeedbackSection';
import FeedbackModal from './FeedbackModal';
import * as configurationService from '@/services/configurationService';
import * as mockFeedbackData from '@/data/mockFeedbackData';
import { feedbackCategoryFor, isFeedbackOpenFromConfig } from '@/utils/feedbackAvailability';

vi.mock('@/services/configurationService', () => ({
  getCategoryFeedbackQuestions: vi.fn(),
}));

vi.mock('@/data/mockFeedbackData', () => ({
  getTicketFeedback: vi.fn(),
  getTicketEmployees: vi.fn(() => [
    { id: 101, name: 'Alex Rivera', jobTitle: 'Support Engineer', department: 'Technical Support' },
  ]),
  getRatedEmployees: vi.fn(() => [
    { id: 101, name: 'Alex Rivera', jobTitle: 'Support Engineer', department: 'Technical Support' },
  ]),
  getEmployeeById: vi.fn(() => null),
  saveFeedback: vi.fn(() => Promise.resolve({ submitted: true })),
  updateFeedback: vi.fn(() => Promise.resolve({ submitted: true })),
  fetchFeedbackForTicket: vi.fn(() => Promise.resolve(null)),
  feedbackTicketId: vi.fn((ticket) => ticket?.ticket_ID ?? ticket?.id),
}));

const resolvedTicket = {
  id: 882,
  ticket_ID: 882,
  title: 'Workstation Setup',
  status: 'Resolved',
  category: 'IT',
};

const enabledResponse = { category: 'IT', questions: [], master_enabled: true, category_enabled: true };
const masterOffResponse = { category: 'IT', questions: [], master_enabled: false, category_enabled: false };
const categoryOffResponse = { category: 'IT', questions: [], master_enabled: true, category_enabled: false };

const recentFeedback = () => ({
  submitted: true,
  submittedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  ratings: { 101: 5 },
  comments: { 101: 'Outstanding support!' },
});

describe('feedback availability helpers', () => {
  it('treats only an explicit false switch as closed', () => {
    expect(isFeedbackOpenFromConfig(enabledResponse)).toBe(true);
    expect(isFeedbackOpenFromConfig(masterOffResponse)).toBe(false);
    expect(isFeedbackOpenFromConfig(categoryOffResponse)).toBe(false);
    expect(isFeedbackOpenFromConfig(null)).toBe(true);
    expect(isFeedbackOpenFromConfig({ questions: [] })).toBe(true);
  });

  it('resolves the category from the ticket, falling back to IT', () => {
    expect(feedbackCategoryFor({ category: 'Electrical' })).toBe('Electrical');
    expect(feedbackCategoryFor({ department: { name: 'Facilities' } })).toBe('Facilities');
    expect(feedbackCategoryFor({ department: 'Service' })).toBe('Service');
    expect(feedbackCategoryFor({})).toBe('IT');
  });
});

describe('TicketFeedbackSection respects the Super Admin feedback switch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the Rate Your Experience prompt while feedback is enabled', async () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(null);
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(enabledResponse);

    render(<TicketFeedbackSection ticket={resolvedTicket} onLeaveFeedback={vi.fn()} />);

    await waitFor(() => expect(configurationService.getCategoryFeedbackQuestions).toHaveBeenCalledWith('IT'));
    expect(screen.getByText('Rate Your Experience')).toBeInTheDocument();
  });

  it('hides the prompt when the master switch is off', async () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(null);
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(masterOffResponse);

    render(<TicketFeedbackSection ticket={resolvedTicket} onLeaveFeedback={vi.fn()} />);

    await waitFor(() => expect(screen.queryByText('Rate Your Experience')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /leave feedback/i })).not.toBeInTheDocument();
  });

  it('hides the prompt when the ticket category switch is off', async () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(null);
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(categoryOffResponse);

    render(<TicketFeedbackSection ticket={resolvedTicket} onLeaveFeedback={vi.fn()} />);

    await waitFor(() => expect(screen.queryByText('Rate Your Experience')).not.toBeInTheDocument());
  });

  it('keeps submitted feedback visible but removes Edit when feedback is off', async () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(recentFeedback());
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(masterOffResponse);

    render(<TicketFeedbackSection ticket={resolvedTicket} onLeaveFeedback={vi.fn()} onEditFeedback={vi.fn()} />);

    await waitFor(() => expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument());
    expect(screen.getByText('Customer Feedback')).toBeInTheDocument();
    expect(screen.queryByText(/editable for/i)).not.toBeInTheDocument();
  });

  it('keeps the prompt when the configuration service cannot be reached', async () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(null);
    configurationService.getCategoryFeedbackQuestions.mockRejectedValue(new Error('Network Error'));

    render(<TicketFeedbackSection ticket={resolvedTicket} onLeaveFeedback={vi.fn()} />);

    await waitFor(() => expect(configurationService.getCategoryFeedbackQuestions).toHaveBeenCalled());
    expect(screen.getByText('Rate Your Experience')).toBeInTheDocument();
  });

  it('does not query the switch for read only staff views', () => {
    mockFeedbackData.getTicketFeedback.mockReturnValue(null);

    render(<TicketFeedbackSection ticket={resolvedTicket} readOnly />);

    expect(configurationService.getCategoryFeedbackQuestions).not.toHaveBeenCalled();
    expect(screen.getByText(/no customer feedback submitted yet/i)).toBeInTheDocument();
  });
});

describe('FeedbackModal respects the Super Admin feedback switch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows Feedback Unavailable instead of default questions when feedback is off', async () => {
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(masterOffResponse);

    render(<FeedbackModal ticket={resolvedTicket} onClose={vi.fn()} />);

    expect(await screen.findByText('Feedback Unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submit feedback/i })).not.toBeInTheDocument();
    expect(mockFeedbackData.saveFeedback).not.toHaveBeenCalled();
  });

  it('shows the form when feedback is enabled', async () => {
    configurationService.getCategoryFeedbackQuestions.mockResolvedValue(enabledResponse);

    render(<FeedbackModal ticket={resolvedTicket} onClose={vi.fn()} />);

    expect(await screen.findByRole('button', { name: /submit feedback/i })).toBeInTheDocument();
    expect(screen.queryByText('Feedback Unavailable')).not.toBeInTheDocument();
  });
});
