import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { formatPHT } from './ticketModalUtils';
import { PriorityBadge } from '@/components/ui/priority-badge';

/**
 * TicketTitleBlock component
 * Displays: Title (21-22px semibold), Badges row (priority, category/dept, status, filed date), Short description (13px)
 */
export default function TicketTitleBlock({
  title,
  priority,
  priorityColor = null,
  status,
  department,
  departments = null,
  category,
  dateFiled,
  description,
  pendingReassignment = false,
  customBadges = null,
  statusPill = null,
  subtitle = null,
  hideStatusBadge = false,
  hideDateBadge = false,
}) {
  const [descExpanded, setDescExpanded] = useState(false);

  const deptList = (() => {
    const raw = Array.isArray(departments) && departments.length > 0
      ? departments
      : (department ? [department] : []);
    const seen = new Set();
    const result = [];
    for (const item of raw) {
      const trimmed = String(item || '').trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(trimmed);
    }
    return result;
  })();

  return (
    <div className="space-y-2">
      {/* Title scaled proportionally to AssignModal standard */}
      <h2
        id="ticket-modal-title"
        className="text-lg sm:text-xl font-bold text-[#1B2033] leading-snug break-words tracking-tight"
      >
        {title || 'Untitled Ticket'}
      </h2>

      {/* Badges row */}
      <div className="flex flex-wrap items-center gap-2">
        {priority && (
          <PriorityBadge
            priority={priority}
            color={priorityColor}
            className="h-auto px-2.5 py-0.5 text-xs"
          />
        )}

        {statusPill && (
          typeof statusPill === 'string' ? (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#EDF2FE] text-[#335CFF]">
              {statusPill}
            </span>
          ) : statusPill
        )}

        {pendingReassignment && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
            Pending reassignment
          </span>
        )}

        {deptList.map((deptName) => (
          <span
            key={deptName}
            className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200"
          >
            {deptName.toLowerCase().includes('dept') || deptName.toLowerCase().includes('department')
              ? deptName
              : `${deptName} Dept`}
          </span>
        ))}

        {deptList.length === 0 && category && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
            {category}
          </span>
        )}

        {status && !pendingReassignment && !hideStatusBadge && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
            {status}
          </span>
        )}

        {dateFiled && !hideDateBadge && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#F5F6FA] text-[#5A6178] border border-[#D5D9E4]">
            Filed {formatPHT(dateFiled)}
          </span>
        )}

        {customBadges}
      </div>

      {/* One-line Subtitle (Equipment Name · Equipment ID · Issue Summary) */}
      {subtitle && (
        <p className="text-xs text-[#5A6178] font-medium leading-relaxed break-words pt-0.5">
          {subtitle}
        </p>
      )}

      {/* Short description (13px) */}
      {description && (
        <div className="text-[13px] text-slate-600 leading-relaxed pt-0.5">
          <div className={`whitespace-pre-wrap break-words ${!descExpanded && description.length > 180 ? 'line-clamp-2' : ''}`}>
            {description}
          </div>
          {description.length > 180 && (
            <button
              type="button"
              onClick={() => setDescExpanded((p) => !p)}
              className="mt-1 text-xs font-semibold text-[#1E2A78] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{descExpanded ? 'Show less' : 'Show full description'}</span>
              {descExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

