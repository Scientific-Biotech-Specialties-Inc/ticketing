import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/services/echo', () => ({ default: null }));
vi.mock('@/hooks/useLockBodyScroll', () => ({ default: vi.fn() }));

import { DocumentDetailModal } from './AIKnowledgeBase';

const baseDoc = {
  id: 1,
  title: 'Printer paper jam',
  description: 'Clearing a paper jam',
  content: 'Open the tray and remove the jammed sheet.',
  chunks_count: 1,
  embeddings_count: 1,
  history: [],
};

function renderDetail(doc) {
  return render(
    <MemoryRouter>
      <DocumentDetailModal isOpen={true} doc={{ ...baseDoc, ...doc }} onClose={vi.fn()} />
    </MemoryRouter>
  );
}

describe('Knowledge Base article view: AI processing status', () => {
  it('shows one compact live line for a healthy published article', () => {
    renderDetail({ publishState: 'Published', status: 'Published', processingStatus: 'Ready for AI Search' });

    expect(screen.getByTestId('kb-ai-status-compact')).toHaveTextContent('Live in AI search');
    expect(screen.getByTestId('kb-ai-status-compact')).toHaveTextContent('1 chunk');
    expect(screen.queryByText('Embeddings Generated')).not.toBeInTheDocument();
    expect(screen.queryByText('Text Extracted')).not.toBeInTheDocument();
  });

  it('keeps the step checklist for a draft', () => {
    renderDetail({ publishState: 'Draft', status: 'Draft', processingStatus: 'Ready for AI Search' });

    expect(screen.queryByTestId('kb-ai-status-compact')).not.toBeInTheDocument();
    expect(screen.getByText('Embeddings Generated')).toBeInTheDocument();
  });

  it('keeps the step checklist and the error when indexing a published article failed', () => {
    renderDetail({
      publishState: 'Published',
      status: 'Published',
      processingStatus: 'Indexing failed',
      indexError: 'Embedding service returned 503',
    });

    expect(screen.queryByTestId('kb-ai-status-compact')).not.toBeInTheDocument();
    expect(screen.getByText('Indexing failed')).toBeInTheDocument();
    expect(screen.getByText('Embedding service returned 503')).toBeInTheDocument();
    expect(screen.getByText('Embeddings Generated')).toBeInTheDocument();
  });

  it('keeps the step checklist while a published article is re-indexing', () => {
    renderDetail({ publishState: 'Published', status: 'Published', processingStatus: 'Indexing' });

    expect(screen.queryByTestId('kb-ai-status-compact')).not.toBeInTheDocument();
    expect(screen.getByText(/Indexing for AI search/)).toBeInTheDocument();
  });

  it('keeps the full panel when a published article has low retrievability', () => {
    renderDetail({
      publishState: 'Published',
      status: 'Published',
      processingStatus: 'Ready for AI Search',
      lowRetrievability: true,
      probeScore: 0.12,
    });

    expect(screen.queryByTestId('kb-ai-status-compact')).not.toBeInTheDocument();
    expect(screen.getByText(/low retrievability/)).toBeInTheDocument();
  });
});
