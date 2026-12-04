/**
 * The category the feedback form is configured under for a ticket. The prompt and the form must
 * resolve it the same way so the per-category on/off switch applies to both.
 */
export function feedbackCategoryFor(ticket) {
  return ticket?.category || ticket?.department?.name || ticket?.department || 'IT';
}

/**
 * Whether the configuration service says new feedback is accepted for a category. The
 * category questions endpoint reports both the Super Admin master switch and the per-category
 * switch. Anything other than an explicit `false` counts as open, so an unreachable
 * configuration service keeps the old behavior (the analytics service still rejects a
 * submission while feedback is disabled).
 */
export function isFeedbackOpenFromConfig(res) {
  return !(res && (res.master_enabled === false || res.category_enabled === false));
}
