import React from 'react';
import { Badge, getStatusBadgeVariant } from '@/components/ui/badge';
import { customStatusBadgeStyle, ticketStatusLabel } from '@/utils/ticketStatusLabel';

/**
 * A ticket's status badge. Shows the custom status name and color when the server sent a label
 * (e.g. "Pending Parts"), otherwise the usual system status badge. Counts and filters elsewhere
 * keep using the system status.
 *
 * With showReopened (customer screens), a reopened ticket that is back with Customer Service and
 * has nobody assigned reads "Reopened". Its status stays In Progress, so filters, tabs and counts
 * are unchanged; this only changes the text on the badge.
 */
export default function TicketStatusBadge({ ticket, fallback = '', showReopened = false }) {
  if (showReopened && ticket?.reopened_awaiting_cs === true) {
    return (
      <Badge
        variant={getStatusBadgeVariant('In Progress')}
        title="Reopened and waiting for Customer Service to assign it"
        data-testid="ticket-status-badge-reopened"
      >
        Reopened
      </Badge>
    );
  }
  const label = ticketStatusLabel(ticket, fallback);
  if (label.isCustom) {
    return (
      <span
        className="inline-flex items-center whitespace-nowrap rounded-full border px-2 py-1 text-xs font-semibold"
        style={customStatusBadgeStyle(label.color)}
        title={ticket?.status ? `Works like ${ticket.status}` : undefined}
        data-testid="ticket-status-badge-custom"
      >
        {label.text}
      </span>
    );
  }
  return <Badge variant={getStatusBadgeVariant(label.text)}>{label.text}</Badge>;
}
