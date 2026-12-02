/**
 * Client side category branch visibility for the staff intake forms.
 *
 * Each category from /api/ticket-form-options carries `branch_ids`: an empty array means every
 * branch can use it, otherwise only the listed branch slugs can. For a logged in employee the
 * payload also carries `effective_branch_id`. The server re-checks visibility at ticket create,
 * so this filter is a convenience, not the guard.
 */

export const CATEGORY_UNAVAILABLE_MESSAGE = 'Pick a category available for this branch.';

/** True when the form options describe an employee caller, so the branch filter applies. */
export function hasEffectiveBranch(options) {
  return Boolean(options) && Object.prototype.hasOwnProperty.call(options, 'effective_branch_id');
}

/** True when the category (with its branch_ids) can be used in the given branch. */
export function isCategoryVisibleTo(category, branchId) {
  const ids = Array.isArray(category?.branch_ids) ? category.branch_ids : [];
  if (ids.length === 0) return true;
  return Boolean(branchId) && ids.includes(branchId);
}

/**
 * Keeps only the categories visible to the caller's effective branch. Without an effective
 * branch in the options (a customer, or an older payload) the list is returned unchanged.
 */
export function filterCategoriesForOptions(categories, options) {
  const list = Array.isArray(categories) ? categories : [];
  if (!hasEffectiveBranch(options)) return list;
  const branchId = options.effective_branch_id || null;
  return list.filter((category) => isCategoryVisibleTo(category, branchId));
}
