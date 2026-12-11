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

const sampleArticles = [
  {
    id: 11,
    title: 'Draft Calibration Guide',
    category: 'Maintenance Guides',
    machine: 'Canon X120',
    version: '1.0',
    file_type: 'PDF',
    size: '1.2 MB',
    uploaded_by: 'Super Admin',
    status: 'Draft',
    publishState: 'Draft',
    processing_status: 'Ready for AI Search',
    tags: [],
    description: 'Draft guide',
    content: 'Step 1',
    history: [],
  },
  {
    id: 12,
    title: 'Archived Old Manual',
    category: 'User Manuals',
    machine: 'Canon X120',
    version: '1.0',
    file_type: 'PDF',
    size: '1.1 MB',
    uploaded_by: 'Super Admin',
    status: 'Archived',
    publishState: 'Archived',
    processing_status: 'Ready for AI Search',
    tags: [],
    description: 'Archived manual',
    content: 'Old content',
    history: [],
  },
  {
    id: 13,
    title: 'Published Printer Manual',
    category: 'User Manuals',
    machine: 'Epson L3110',
    version: '2.0',
    file_type: 'PDF',
    size: '2.0 MB',
    uploaded_by: 'Super Admin',
    // Backend formatArticle maps Published -> status: 'Ready', publishState: 'Published'
    status: 'Ready',
    publishState: 'Published',
    processing_status: 'Ready for AI Search',
    tags: [],
    description: 'Published manual',
    content: 'Step 1',
    history: [],
  },
];

describe('AIKnowledgeBase publish status and tab pills', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockClient.get.mockResolvedValue({
      data: { success: true, data: sampleArticles },
    });
  });

  it('hides the Draft pill in the Draft tab while keeping Archived pill for archived items', async () => {
    render(
      <MemoryRouter>
        <AIKnowledgeBase />
      </MemoryRouter>
    );

    const draftRow = (await screen.findByText('Draft Calibration Guide')).closest('tr');
    const archivedRow = screen.getByText('Archived Old Manual').closest('tr');

    expect(within(draftRow).queryByText('Draft')).not.toBeInTheDocument();
    expect(within(draftRow).getByText('Ready for AI Search')).toBeInTheDocument();
    expect(within(archivedRow).getByText('Archived')).toBeInTheDocument();
  });

  it('publishes a draft directly to Published, hides Ready/Published pills in Published tab, and shows Unpublish', async () => {
    mockClient.post.mockResolvedValue({
      data: {
        success: true,
        data: {
          ...sampleArticles[0],
          status: 'Ready',
          publishState: 'Published',
          processing_status: 'Ready for AI Search',
        },
      },
    });

    render(
      <MemoryRouter>
        <AIKnowledgeBase />
      </MemoryRouter>
    );

    const draftRow = (await screen.findByText('Draft Calibration Guide')).closest('tr');
    fireEvent.pointerDown(within(draftRow).getByRole('button', { name: 'Actions' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    fireEvent.click(await screen.findByText('Publish'));

    await waitFor(() => expect(mockClient.post).toHaveBeenCalledWith('/articles/11/publish', { actor: 'Super Admin' }));

    // Switch to the Published tab
    fireEvent.click(screen.getByRole('button', { name: /Published/i }));

    const newlyPublishedRow = (await screen.findByText('Draft Calibration Guide')).closest('tr');
    const existingPublishedRow = screen.getByText('Published Printer Manual').closest('tr');

    // Neither Published nor Ready pills should be rendered inside the Published tab
    expect(within(newlyPublishedRow).queryByText('Published')).not.toBeInTheDocument();
    expect(within(newlyPublishedRow).queryByText('Ready')).not.toBeInTheDocument();
    expect(within(existingPublishedRow).queryByText('Published')).not.toBeInTheDocument();
    expect(within(existingPublishedRow).queryByText('Ready')).not.toBeInTheDocument();

    // Actions menu on Published rows should offer Unpublish, not Publish again
    fireEvent.pointerDown(within(newlyPublishedRow).getByRole('button', { name: 'Actions' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    expect(await screen.findByText('Unpublish')).toBeInTheDocument();
    expect(screen.queryByText('Publish')).not.toBeInTheDocument();
  });
});
