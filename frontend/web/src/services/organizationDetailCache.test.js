import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  peekOrganizationSection,
  storeOrganizationSection,
  clearOrganizationDetailCache,
} from './organizationDetailCache';

describe('organizationDetailCache', () => {
  beforeEach(() => clearOrganizationDetailCache());
  afterEach(() => vi.useRealTimers());

  it('returns what was stored for the same section and hospital only', () => {
    storeOrganizationSection('users', 7, [{ id: 1 }]);
    expect(peekOrganizationSection('users', 7)).toEqual([{ id: 1 }]);
    expect(peekOrganizationSection('users', 8)).toBeUndefined();
    expect(peekOrganizationSection('contracts', 7)).toBeUndefined();
  });

  it('expires entries after 60 seconds', () => {
    vi.useFakeTimers();
    storeOrganizationSection('contracts', 7, []);
    vi.advanceTimersByTime(59_000);
    expect(peekOrganizationSection('contracts', 7)).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(peekOrganizationSection('contracts', 7)).toBeUndefined();
  });

  it('clear drops every entry', () => {
    storeOrganizationSection('users', 7, []);
    storeOrganizationSection('equipment', 7, { data: [], directoryAvailable: true });
    clearOrganizationDetailCache();
    expect(peekOrganizationSection('users', 7)).toBeUndefined();
    expect(peekOrganizationSection('equipment', 7)).toBeUndefined();
  });
});
