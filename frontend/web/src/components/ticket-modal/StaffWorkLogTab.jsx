import React, { useMemo } from 'react';
import { Clock, Lock } from 'lucide-react';
import { Badge, getStatusBadgeVariant, toTitleCase } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Formats a work log's calendar date ("YYYY-MM-DD") as "Dec 11, 2026". The value is a
 * plain date with no time, so it is built in local time to avoid shifting a day.
 */
const formatLogDate = (value) => {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value || 'No date';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const formatHours = (hours) => {
  const rounded = Math.round(hours * 100) / 100;
  return `${rounded} ${rounded === 1 ? 'hr' : 'hrs'}`;
};

/**
 * StaffWorkLogTab component
 * Read-only list of the work logs technicians recorded on a ticket: who logged it,
 * the date worked, the task, the hours and the approval status, newest first, with
 * the total hours at the top. Staff only; customers never receive work logs.
 */
export default function StaffWorkLogTab({ worklogs = [], isLoading = false, className = '' }) {
  const sortedLogs = useMemo(() => {
    const dayOf = (log) => String(log?.log_date || '').slice(0, 10);
    return (worklogs || [])
      .map((log, idx) => ({ log, idx }))
      .sort((a, b) => (
        dayOf(b.log).localeCompare(dayOf(a.log))
        || String(b.log?.created_at || '').localeCompare(String(a.log?.created_at || ''))
        || (b.idx - a.idx)
      ))
      .map(({ log }) => log);
  }, [worklogs]);

  const totalHours = useMemo(
    () => sortedLogs.reduce((sum, log) => sum + (Number(log?.hours_spent) || 0), 0),
    [sortedLogs],
  );

  if (isLoading && sortedLogs.length === 0) {
    return (
      <div className={`space-y-2 pt-1 ${className}`} data-testid="worklog-skeleton">
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className={`space-y-4 pt-1 ${className}`}>
      <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[#F8F9FA] border border-[#D5D9E4] text-xs">
        <div className="flex items-center gap-2 text-[#1B2033]">
          <Lock className="w-3.5 h-3.5 text-[#5A6178] shrink-0" />
          <span className="font-medium">Recorded by the assigned technicians. Hidden from the customer.</span>
        </div>
        <span className="inline-flex items-center gap-1 font-bold text-[#252578] shrink-0">
          <Clock className="w-3.5 h-3.5" />
          {formatHours(totalHours)} total
        </span>
      </div>

      <div className="space-y-2">
        <span className="text-xs font-bold uppercase tracking-wider text-[#5A6178] block">
          Work Logs ({sortedLogs.length})
        </span>

        {sortedLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#5A6178] rounded-xl border border-dashed border-[#D5D9E4] bg-[#F5F6FA]">
            No work logged on this ticket yet. Entries appear here once a technician records time.
          </div>
        ) : (
          <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {sortedLogs.map((log, idx) => {
              const author = String(log.employee_name || '').trim()
                || (log.employee_id ? `Employee #${log.employee_id}` : 'Technician');
              return (
                <li
                  key={log.id || idx}
                  data-testid="worklog-entry"
                  className="bg-white border border-[#D5D9E4] rounded-xl p-3 text-xs shadow-2xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[#5A6178]">
                    <span className="font-bold text-[#1E2A78] truncate">{author}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {log.status && (
                        <Badge variant={getStatusBadgeVariant(log.status)}>{toTitleCase(log.status)}</Badge>
                      )}
                      <span className="text-[10px]">{formatLogDate(log.log_date)}</span>
                    </div>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[#1B2033] leading-relaxed break-words whitespace-pre-wrap">
                      {log.task_description}
                    </p>
                    <span className="font-semibold text-[#1B2033] shrink-0">
                      {formatHours(Number(log.hours_spent) || 0)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
