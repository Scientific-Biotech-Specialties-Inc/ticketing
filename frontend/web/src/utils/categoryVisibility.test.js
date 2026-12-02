import { describe, it, expect } from 'vitest';
import { filterCategoriesForOptions, isCategoryVisibleTo } from './categoryVisibility';

const categories = [
  { value: 1, label: 'Everyone', branch_ids: [] },
  { value: 2, label: 'Makati Only', branch_ids: ['sbsi-makati'] },
  { value: 3, label: 'Legacy (no field)' },
];

describe('category branch visibility', () => {
  it('treats an empty or missing set as visible to every branch', () => {
    expect(isCategoryVisibleTo(categories[0], 'sbsi-cebu')).toBe(true);
    expect(isCategoryVisibleTo(categories[2], 'sbsi-cebu')).toBe(true);
  });

  it('keeps only categories visible to the effective branch for an employee', () => {
    const cebu = filterCategoriesForOptions(categories, { effective_branch_id: 'sbsi-cebu' });
    expect(cebu.map((c) => c.value)).toEqual([1, 3]);

    const makati = filterCategoriesForOptions(categories, { effective_branch_id: 'sbsi-makati' });
    expect(makati.map((c) => c.value)).toEqual([1, 2, 3]);
  });

  it('hides scoped categories when the employee has no branch at all', () => {
    expect(filterCategoriesForOptions(categories, { effective_branch_id: null }).map((c) => c.value)).toEqual([1, 3]);
  });

  it('does not filter for customers (no effective branch in the payload)', () => {
    expect(filterCategoriesForOptions(categories, {})).toHaveLength(3);
  });
});
