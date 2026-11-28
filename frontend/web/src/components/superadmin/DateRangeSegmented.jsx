import React, { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Calendar } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RANGE_OPTIONS, formatCustomRangeLabel } from '@/utils/dashboardRange';
import { resolveStartDateUpdate, resolveEndDateUpdate, isDateRangeValid, DATE_RANGE_ERROR_MESSAGE } from '@/utils/dateUtils';
import { cn } from '@/lib/utils';

const BUTTON_CLASS = 'text-xs h-7 px-2.5 font-medium shrink-0 whitespace-nowrap';

/**
 * Period buttons: Today, 7 Days, 30 Days, 90 Days, Custom. Custom opens a date range popover and, once
 * applied, shows the range as its label ("Nov 1 – Nov 27").
 */
export default function DateRangeSegmented({ rangeId, from, to, onChange }) {
  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState(from || '');
  const [draftEnd, setDraftEnd] = useState(to || '');
  const [error, setError] = useState('');

  const openCustom = (next) => {
    if (next) {
      setDraftStart(from || '');
      setDraftEnd(to || '');
      setError('');
    }
    setOpen(next);
  };

  const applyCustom = () => {
    if (!draftStart || !draftEnd) {
      setError('Choose a start and end date.');
      return;
    }
    if (!isDateRangeValid(draftStart, draftEnd)) {
      setError(DATE_RANGE_ERROR_MESSAGE);
      return;
    }
    onChange({ rangeId: 'custom', from: draftStart, to: draftEnd });
    setOpen(false);
  };

  return (
    <div role="group" aria-label="Date range" className="flex items-center gap-1.5 flex-wrap">
      {RANGE_OPTIONS.filter((o) => o.id !== 'custom').map((opt) => (
        <Button
          key={opt.id}
          variant={rangeId === opt.id ? 'default' : 'outline'}
          size="sm"
          aria-pressed={rangeId === opt.id}
          onClick={() => onChange({ rangeId: opt.id, from: '', to: '' })}
          className={BUTTON_CLASS}
        >
          {opt.label}
        </Button>
      ))}

      <Popover.Root open={open} onOpenChange={openCustom}>
        <Popover.Trigger asChild>
          <Button
            variant={rangeId === 'custom' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={rangeId === 'custom'}
            aria-label={rangeId === 'custom' ? `Custom range: ${formatCustomRangeLabel(from, to)}` : 'Custom range'}
            className={cn(BUTTON_CLASS, 'gap-1.5')}
          >
            <Calendar className="w-3.5 h-3.5" />
            {rangeId === 'custom' ? formatCustomRangeLabel(from, to) : 'Custom'}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={8}
            className="z-50 w-72 rounded-xl border border-border bg-card p-4 shadow-lg space-y-4 font-sans animate-in fade-in-0 zoom-in-95"
          >
            <p className="text-xs font-semibold text-slate-dark">Custom date range</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-muted">
                Start date
                <input
                  type="date"
                  value={draftStart}
                  onChange={(e) => {
                    const next = resolveStartDateUpdate(e.target.value, draftEnd);
                    setDraftStart(next.startDate);
                    setDraftEnd(next.endDate);
                    setError(next.error);
                  }}
                  className="bg-card border border-border rounded-lg px-2 py-1 text-xs text-slate-dark focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-muted">
                End date
                <input
                  type="date"
                  min={draftStart || undefined}
                  value={draftEnd}
                  onChange={(e) => {
                    const next = resolveEndDateUpdate(draftStart, e.target.value);
                    if (!next.valid) {
                      setError(next.error);
                      return;
                    }
                    setDraftEnd(next.endDate);
                    setError('');
                  }}
                  className="bg-card border border-border rounded-lg px-2 py-1 text-xs text-slate-dark focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </label>
            </div>
            {error && (
              <p role="alert" className="text-[11px] text-destructive font-medium">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" className="text-xs" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" className="text-xs" onClick={applyCustom}>
                Apply
              </Button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
