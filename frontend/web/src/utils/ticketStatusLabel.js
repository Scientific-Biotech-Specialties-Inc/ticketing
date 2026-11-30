/**
 * What a ticket's status looks like on screen. When the server sends a custom status label
 * (custom_status: { id, name, color_code }), it wins over the system status name. The server
 * only sends a label while it still matches the ticket's system status, so no extra check here.
 *
 * Reports and dashboards keep counting by system status; this is display only.
 */
export function ticketStatusLabel(ticket, fallback = '') {
  const custom = ticket?.custom_status;
  if (custom && custom.name) {
    return { text: custom.name, color: custom.color_code || null, isCustom: true };
  }
  return { text: displayStatusName(ticket?.status || fallback), color: null, isCustom: false };
}

/**
 * The status name shown on screen. The database still stores the cancelled status as
 * "Discarded" (reports and filters match on it), but every screen and the Transition Matrix
 * call it "Cancelled".
 */
export function displayStatusName(status) {
  if (status === 'Discarded' || status === 'Discarded by Customer') return 'Cancelled';
  return status;
}

/** Inline badge colors for a custom status: tinted background, colored text and border. */
export function customStatusBadgeStyle(color) {
  if (!color || !/^#[0-9A-Fa-f]{6}$/.test(color)) return undefined;
  return {
    backgroundColor: `${color}1A`,
    color,
    borderColor: `${color}66`,
  };
}
