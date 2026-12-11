import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockClient = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  interceptors: { request: { use: vi.fn() } },
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => mockClient),
  },
}));

vi.mock('@/api/axiosInstance', () => ({
  default: { get: vi.fn(() => Promise.resolve({ data: { success: false } })), post: vi.fn() },
}));

vi.mock('@/services/echo', () => ({
  default: {
    channel: () => ({
      listen: vi.fn(),
      stopListening: vi.fn(),
    }),
  },
}));

vi.mock('@/hooks/useLockBodyScroll', () => ({ default: vi.fn() }));
vi.mock('@/auth/tokenStore', () => ({ default: { getToken: () => 'test-token' } }));

import AIKnowledgeBase from './AIKnowledgeBase';

const article = (overrides) => ({
  category: 'User Manuals',
  machine: 'Canon X120',
  version: '1.0',
  file_type: 'ARTICLE',
  size: '1.0 MB',
  uploaded_by: 'Super Admin',
  processing_status: 'Ready for AI Search',
  tags: [],
  description: 'Guide',
  content: 'Step 1',
  history: [],
  ...overrides,
});

const draft = article({ id: 21, title: 'Draft Paper Jam Guide', status: 'Draft', publishState: 'Draft' });
const published = article({ id: 22, title: 'Published Toner Guide', status: 'Ready', publishState: 'Published' });

const renderPage = () => render(
  <MemoryRouter>
    <AIKnowledgeBase />
  </MemoryRouter>
);

describe('AIKnowledgeBase duplicate articles and publish redirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mockClient.get.mockResolvedValue({ data: { success: true, data: [draft, published] } });
  });

  it('has no row selection checkboxes', async () => {
    renderPage();
    await screen.findByText('Draft Paper Jam Guide');

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('shows the Already Exists modal when the server rejects a duplicate article', async () => {
    mockClient.post.mockRejectedValue({
      response: {
        status: 409,
        data: {
          success: false,
          error_code: 'DUPLICATE_ARTICLE',
          message: 'A knowledge base article already covers this: "Published Toner Guide" (Published). Edit that article instead of adding a duplicate.',
          existing_article_id: 22,
        },
      },
    });

    renderPage();
    await screen.findByText('Draft Paper Jam Guide');

    fireEvent.click(screen.getAllByRole('button', { name: /Create Article/i })[0]);
    fireEvent.change(screen.getByPlaceholderText(/Printer Paper Jam Clearing Procedure/i), { target: { value: 'Published Toner Guide' } });
    fireEvent.change(screen.getByDisplayValue('Select category'), { target: { value: 'User Manuals' } });
    fireEvent.change(screen.getByPlaceholderText(/Symptoms & Problem Description/i), { target: { value: 'Step 1: replace the toner.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create & Index Article' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm & Create Article' }));

    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 3000 });
    expect(within(dialog).getByText('Article Already Exists')).toBeInTheDocument();
    expect(within(dialog).getByText(/already covers this: "Published Toner Guide"/)).toBeInTheDocument();

    // Go Back returns to the form with what was typed still there.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go Back' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Published Toner Guide')).toBeInTheDocument();
  });

  it('switches to the Published tab and highlights the article after publishing', async () => {
    mockClient.post.mockResolvedValue({
      data: { success: true, data: { ...draft, status: 'Ready', publishState: 'Published' } },
    });

    renderPage();
    const draftRow = (await screen.findByText('Draft Paper Jam Guide')).closest('tr');
    fireEvent.pointerDown(within(draftRow).getByRole('button', { name: 'Actions' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    fireEvent.click(await screen.findByText('Publish'));

    await waitFor(() => expect(mockClient.post).toHaveBeenCalledWith('/articles/21/publish', { actor: 'Super Admin' }));

    // The Published tab is shown without clicking it, with the new article highlighted.
    const publishedRow = (await screen.findByText('Draft Paper Jam Guide')).closest('tr');
    expect(screen.getByText('Published Toner Guide')).toBeInTheDocument();
    await waitFor(() => expect(publishedRow).toHaveAttribute('data-highlighted', 'true'));
    expect(screen.getByText('Published Toner Guide').closest('tr')).not.toHaveAttribute('data-highlighted');
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
  });
});
