import { describe, it, expect } from 'vitest';
import { formatTitleWithBadge, setDocumentTitleBadge } from './PageTitleUpdater.jsx';

describe('formatTitleWithBadge', () => {
  it('leaves the title alone when there are no unread notifications', () => {
    expect(formatTitleWithBadge('My Tickets – SBSI', 0)).toBe('My Tickets – SBSI');
    expect(formatTitleWithBadge('My Tickets – SBSI', undefined)).toBe('My Tickets – SBSI');
  });

  it('prefixes the unread count', () => {
    expect(formatTitleWithBadge('My Tickets – SBSI', 3)).toBe('(3) My Tickets – SBSI');
  });

  it('caps large counts at 99+', () => {
    expect(formatTitleWithBadge('My Tickets – SBSI', 150)).toBe('(99+) My Tickets – SBSI');
  });
});

describe('setDocumentTitleBadge', () => {
  it('adds and clears the prefix on document.title', () => {
    setDocumentTitleBadge(5);
    expect(document.title.startsWith('(5)')).toBe(true);
    setDocumentTitleBadge(0);
    expect(document.title.startsWith('(')).toBe(false);
  });
});
