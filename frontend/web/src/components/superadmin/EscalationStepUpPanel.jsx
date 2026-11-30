import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  Building2,
  Clock,
  Info,
  Loader2,
  RotateCcw,
  Save,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react';
import { PersistentBanner } from '@/components/ui/alert-banner';
import { Button } from '@/components/ui/button';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { Input } from '@/components/ui/input';
import { PriorityBadge } from '@/components/ui/priority-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/context/ToastContext';
import { getBranches, getPrioritySlas } from '@/services/ticketService';
import {
  getEscalationStepUpConfig,
  resetEscalationStepUpConfig,
  saveEscalationStepUpConfig,
} from '@/services/configurationService';

export const MIN_MINUTES = 15;
export const MAX_MINUTES = 10080;
export const MIN_REMINDER = 50;
export const MAX_REMINDER = 95;

const CLOCK_OPTIONS = [
  { value: 'wall', label: '24/7', title: 'Wall clock (24/7)' },
  { value: 'business', label: 'Business hrs', title: 'Business hours' },
];

const REMINDER_PRESETS = ['50', '75', '80', '90'];

const DURATION_UNITS = [
  { value: 'mins', label: 'mins', factor: 1 },
  { value: 'hours', label: 'hrs', factor: 60 },
  { value: 'days', label: 'days', factor: 1440 },
];

const WEEKDAY_LABELS = {
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
  7: 'Sun',
};

const toMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/** Format a minute count into human-readable hours/days (e.g. 240 -> "4 hrs"). */
export function formatDuration(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return '';
  const mins = Number(trimmed);
  if (mins <= 0) return '';
  if (mins < 60) return `${mins} ${mins === 1 ? 'min' : 'mins'}`;
  const days = Math.floor(mins / 1440);
  const remAfterDays = mins % 1440;
  const hours = Math.floor(remAfterDays / 60);
  const remMins = remAfterDays % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hr' : 'hrs'}`);
  if (remMins > 0) parts.push(`${remMins}m`);
  return parts.join(' ');
}

function pickDurationUnit(minutes) {
  const trimmed = String(minutes ?? '').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return 'mins';
  const m = Number(trimmed);
  if (m <= 0) return 'mins';
  if (m % 1440 === 0) return 'days';
  if (m % 60 === 0) return 'hours';
  return 'mins';
}

function formatUnitValue(minutes, unit) {
  const trimmed = String(minutes ?? '').trim();
  if (trimmed === '') return '';
  if (!/^\d+$/.test(trimmed)) return trimmed;
  const m = Number(trimmed);
  const factor = DURATION_UNITS.find((u) => u.value === unit)?.factor || 1;
  const val = m / factor;
  return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(2)));
}

function durationToMinutes(text, unit) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return '';
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return '';
  const factor = DURATION_UNITS.find((u) => u.value === unit)?.factor || 1;
  return String(Math.round(num * factor));
}

function formatBusinessHoursSummary(bh) {
  if (!bh || typeof bh !== 'object') return null;
  if (!bh.enabled) {
    return {
      enabled: false,
      text: 'Business hours are currently disabled in Department SLAs, so all windows count 24/7.',
    };
  }
  const days = (Array.isArray(bh.workingDays) ? bh.workingDays : [1, 2, 3, 4, 5])
    .map((d) => WEEKDAY_LABELS[Number(d)])
    .filter(Boolean)
    .join(', ');
  return {
    enabled: true,
    text: `${bh.startTime || '08:00'}–${bh.endTime || '17:00'} (${bh.timezone || 'Asia/Manila'}) on ${days || 'configured working days'}`,
  };
}

/** Server section -> form state; every current priority gets a row, missing ones start from the fallback. */
export function toForm(config, priorities) {
  const fallback = { minutes: Number(config?.fallback?.minutes) || 480, clock: config?.fallback?.clock || 'business' };
  const system = toMap(config?.priorities);
  const rows = {};
  priorities.forEach((p) => {
    const entry = system[String(p.id)] || fallback;
    rows[p.id] = { minutes: String(entry.minutes), clock: entry.clock };
  });
  const branches = {};
  Object.entries(toMap(config?.branches)).forEach(([branchId, override]) => {
    const overridePriorities = {};
    Object.entries(toMap(override?.priorities)).forEach(([pid, entry]) => {
      overridePriorities[pid] = { minutes: String(entry.minutes), clock: entry.clock };
    });
    branches[branchId] = { enabled: override?.enabled !== false, priorities: overridePriorities };
  });

  return {
    enabled: config?.enabled !== false,
    reminder_percent: String(config?.reminder_percent ?? 75),
    priorities: rows,
    fallback: { minutes: String(fallback.minutes), clock: fallback.clock },
    branches,
  };
}

const validMinutes = (v) => /^\d+$/.test(String(v).trim()) && Number(v) >= MIN_MINUTES && Number(v) <= MAX_MINUTES;

/**
 * Form state -> payload. Only current priorities are sent, so keys of deleted priorities drop out
 * on save. A branch override row with no minutes uses the system value.
 */
export function toPayload(form, priorities) {
  const ids = new Set(priorities.map((p) => String(p.id)));
  const entry = (row) => ({ minutes: Number(row.minutes), clock: row.clock });
  const system = {};
  Object.entries(form.priorities).forEach(([pid, row]) => {
    if (ids.has(String(pid))) system[pid] = entry(row);
  });
  const branches = {};
  Object.entries(form.branches).forEach(([branchId, override]) => {
    const overridePriorities = {};
    Object.entries(override.priorities).forEach(([pid, row]) => {
      if (ids.has(String(pid)) && String(row.minutes).trim() !== '') overridePriorities[pid] = entry(row);
    });
    branches[branchId] = { enabled: override.enabled, priorities: overridePriorities };
  });

  return {
    enabled: form.enabled,
    reminder_percent: Number(form.reminder_percent),
    priorities: system,
    fallback: entry(form.fallback),
    branches,
  };
}

/** Field errors keyed like the server's 422 errors (priorities.3.minutes, branches.2.priorities.1.minutes). */
export function validateForm(form) {
  const errors = {};
  const pct = String(form.reminder_percent).trim();
  if (!/^\d+$/.test(pct) || Number(pct) < MIN_REMINDER || Number(pct) > MAX_REMINDER) {
    errors.reminder_percent = `Use a whole number from ${MIN_REMINDER} to ${MAX_REMINDER}.`;
  }
  const minutesError = `Use ${MIN_MINUTES} to ${MAX_MINUTES} minutes (one week).`;
  Object.entries(form.priorities).forEach(([pid, row]) => {
    if (!validMinutes(row.minutes)) errors[`priorities.${pid}.minutes`] = minutesError;
  });
  if (!validMinutes(form.fallback.minutes)) errors['fallback.minutes'] = minutesError;
  Object.entries(form.branches).forEach(([branchId, override]) => {
    Object.entries(override.priorities).forEach(([pid, row]) => {
      if (String(row.minutes).trim() !== '' && !validMinutes(row.minutes)) {
        errors[`branches.${branchId}.priorities.${pid}.minutes`] = minutesError;
      }
    });
  });
  return errors;
}

/** Reminder percent clamped to the allowed range, or the default when the field is not a number yet. */
const clampPercent = (value) =>
  /^\d+$/.test(String(value).trim())
    ? Math.min(MAX_REMINDER, Math.max(MIN_REMINDER, Number(value)))
    : 75;

/** Laravel 422 errors flattened to their first message per field. */
const flattenServerErrors = (err) => {
  const serverErrors = err?.response?.data?.errors;
  if (!serverErrors || typeof serverErrors !== 'object') return null;
  const flat = {};
  Object.entries(serverErrors).forEach(([key, messages]) => {
    flat[key] = Array.isArray(messages) ? messages[0] : String(messages);
  });
  return flat;
};

/**
 * Loads the escalation step-up section with the current priorities and branches, and owns the
 * form, dirty tracking, save and reset. The section is saved as one document, so the system tab
 * and the per-branch view both write through here.
 */
export function useEscalationStepUpConfig() {
  const toast = useToast();
  const [priorities, setPriorities] = useState([]);
  const [branches, setBranches] = useState([]);
  const [form, setForm] = useState(null);
  const [savedForm, setSavedForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const [config, prioritySlas, branchList] = await Promise.all([
          getEscalationStepUpConfig(),
          getPrioritySlas().catch(() => ({ priorities: [] })),
          getBranches().catch(() => []),
        ]);
        if (!active) return;
        const list = (Array.isArray(prioritySlas?.priorities) ? prioritySlas.priorities : [])
          .map((p) => ({ id: Number(p.id), name: p.name, color: p.color ?? null }))
          .filter((p) => p.id > 0);
        setPriorities(list);
        setBranches(Array.isArray(branchList) ? branchList : []);
        const initial = toForm(config, list);
        setForm(initial);
        setSavedForm(initial);
        setErrors({});
      } catch (err) {
        if (active) toast.error(err?.response?.data?.message || 'Could not load the escalation settings.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // Load once on open; toast identity is stable enough not to refetch on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isDirty = useMemo(
    () => Boolean(form && savedForm && JSON.stringify(form) !== JSON.stringify(savedForm)),
    [form, savedForm]
  );

  const branchName = useCallback(
    (id) => branches.find((b) => String(b.id) === String(id))?.name || `Branch #${id}`,
    [branches]
  );

  const update = useCallback((patch) => setForm((prev) => ({ ...prev, ...patch })), []);
  const updateBranch = useCallback(
    (branchId, patch) =>
      setForm((prev) => ({
        ...prev,
        branches: { ...prev.branches, [branchId]: { ...prev.branches[branchId], ...patch } },
      })),
    []
  );
  const removeBranch = useCallback(
    (branchId) =>
      setForm((prev) => {
        const next = { ...prev.branches };
        delete next[branchId];
        return { ...prev, branches: next };
      }),
    []
  );

  const discard = useCallback(() => {
    if (!savedForm) return;
    setForm(savedForm);
    setErrors({});
  }, [savedForm]);

  const save = useCallback(
    async (successMessage) => {
      const found = validateForm(form);
      setErrors(found);
      if (Object.keys(found).length > 0) return false;
      setSaving(true);
      try {
        const saved = await saveEscalationStepUpConfig(toPayload(form, priorities));
        const next = toForm(saved, priorities);
        setForm(next);
        setSavedForm(next);
        toast.success(successMessage, 'Saved');
        return true;
      } catch (err) {
        const flat = flattenServerErrors(err);
        if (flat) setErrors(flat);
        toast.error(err?.response?.data?.message || 'Could not save the escalation settings.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [form, priorities, toast]
  );

  const reset = useCallback(async () => {
    setResetting(true);
    try {
      const value = await resetEscalationStepUpConfig();
      const next = toForm(value, priorities);
      setForm(next);
      setSavedForm(next);
      setErrors({});
      toast.success('Escalation settings reset to the defaults.', 'Reset');
      return true;
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not reset the escalation settings.');
      return false;
    } finally {
      setResetting(false);
    }
  }, [priorities, toast]);

  return {
    loading: loading || !form,
    priorities,
    branches,
    branchName,
    form,
    savedForm,
    errors,
    isDirty,
    saving,
    resetting,
    update,
    updateBranch,
    removeBranch,
    discard,
    save,
    reset,
  };
}

/** Number + unit selector (mins / hrs / days) that reports total minutes as a string. */
function WindowDurationInput({ id, label, minutes, onChange, placeholder, disabled = false, error }) {
  const [unit, setUnit] = useState(() => pickDurationUnit(minutes));
  const [text, setText] = useState(() => formatUnitValue(minutes, pickDurationUnit(minutes)));

  useEffect(() => {
    if (String(minutes ?? '') === durationToMinutes(text, unit)) return;
    const nextUnit = pickDurationUnit(minutes);
    setUnit(nextUnit);
    setText(formatUnitValue(minutes, nextUnit));
    // Re-sync only when the external minutes value changes (load, discard, reset).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minutes]);

  const handleTextChange = (e) => {
    const raw = e.target.value;
    const cleaned = unit === 'mins' ? raw.replace(/[^\d]/g, '') : raw.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
    setText(cleaned);
    onChange(durationToMinutes(cleaned, unit));
  };

  const handleUnitChange = (e) => {
    const nextUnit = e.target.value;
    setUnit(nextUnit);
    const nextText = nextUnit === 'mins' && text.includes('.') ? String(Math.round(Number(text) || 0)) : text;
    if (nextText !== text) setText(nextText);
    onChange(durationToMinutes(nextText, nextUnit));
  };

  return (
    <div className="inline-flex items-center gap-2">
      <Input
        id={id}
        inputMode={unit === 'mins' ? 'numeric' : 'decimal'}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        onChange={handleTextChange}
        error={Boolean(error)}
        aria-invalid={Boolean(error)}
        className="w-24 h-9 text-sm font-semibold tabular-nums text-right pr-3"
      />
      <select
        aria-label={`${label} unit`}
        value={unit}
        disabled={disabled}
        onChange={handleUnitChange}
        className="h-9 rounded-lg border border-slate-200 bg-surface px-2.5 text-xs font-semibold text-dark-slate shadow-sm outline-none transition-all focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        {DURATION_UNITS.map((u) => (
          <option key={u.value} value={u.value}>
            {u.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One priority row of a step-up window table. */
function WindowRow({
  label,
  subtitle,
  priorityColor,
  isFallback = false,
  row,
  systemRow,
  reminderPercent,
  active = true,
  controlsDisabled = false,
  onChange,
  onResetOverride,
  error,
  placeholder,
  idPrefix,
}) {
  const hasMinutes = String(row.minutes).trim() !== '';
  const isInheriting = Boolean(systemRow) && !hasMinutes;
  const isOverridden = Boolean(systemRow) && hasMinutes;
  const effectiveMinutes = isInheriting ? systemRow.minutes : row.minutes;
  const effectiveClock = isInheriting ? systemRow.clock : row.clock;
  const systemReadable = systemRow ? formatDuration(systemRow.minutes) : '';

  const reminderMinutes =
    active && /^\d+$/.test(String(reminderPercent).trim()) && validMinutes(effectiveMinutes)
      ? Math.round((Number(effectiveMinutes) * clampPercent(reminderPercent)) / 100)
      : null;
  const remainingMinutes =
    reminderMinutes !== null ? Math.max(0, Number(effectiveMinutes) - reminderMinutes) : null;
  const reminderReadable = reminderMinutes !== null ? formatDuration(reminderMinutes) : '';
  const remainingReadable = remainingMinutes !== null && remainingMinutes > 0 ? formatDuration(remainingMinutes) : '';

  const handleClockSelect = (clockValue) => {
    if (controlsDisabled) return;
    if (isInheriting && systemRow) {
      // Branch overrides ignore clock unless minutes are set, so materialize the system minutes first.
      onChange({ minutes: systemRow.minutes, clock: clockValue });
      return;
    }
    onChange({ ...row, clock: clockValue });
  };

  return (
    <tr
      className={`align-middle transition-colors ${
        isFallback ? 'bg-page/80 border-t-2 border-border' : 'bg-white hover:bg-page/60'
      }`}
    >
      {/* Priority */}
      <td className="px-6 py-4 w-56">
        <div className="flex flex-col items-start gap-1">
          <label htmlFor={`${idPrefix}-minutes`} className="inline-flex items-center cursor-pointer">
            {isFallback ? (
              <span className="inline-flex items-center rounded-full border border-border bg-white px-3 py-1 text-xs font-semibold text-dark-slate">
                {label}
              </span>
            ) : (
              <PriorityBadge priority={label} color={priorityColor} size="lg" />
            )}
          </label>
          {subtitle && <span className="text-xs text-muted-slate">{subtitle}</span>}
          {isOverridden && (
            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold text-primary bg-brand-bg">
              Custom
            </span>
          )}
        </div>
      </td>

      {/* Step-up window */}
      <td className="px-4 py-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <WindowDurationInput
              id={`${idPrefix}-minutes`}
              label={label}
              minutes={row.minutes}
              placeholder={placeholder}
              disabled={controlsDisabled}
              error={error}
              onChange={(mins) => onChange({ ...row, minutes: mins })}
            />

            {isInheriting && (
              <span className="text-xs font-medium text-muted-slate">
                Inherits {systemReadable || `${systemRow.minutes} mins`}
              </span>
            )}

            {isOverridden && onResetOverride && (
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={onResetOverride}
                title="Revert to the system window"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-slate hover:bg-slate-100 hover:text-dark-slate disabled:opacity-50 cursor-pointer"
              >
                <X className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          )}
        </div>
      </td>

      {/* Reminder preview */}
      <td className="px-4 py-4">
        {reminderReadable ? (
          <div className="flex items-start gap-2">
            <Bell className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
            <div className="flex flex-col leading-tight">
              <span className="text-sm font-medium text-dark-slate">After {reminderReadable}</span>
              {remainingReadable && (
                <span className="text-xs text-muted-slate">{remainingReadable} before step-up</span>
              )}
            </div>
          </div>
        ) : (
          <span className="text-xs font-medium text-muted-slate">{active ? '—' : 'Paused'}</span>
        )}
      </td>

      {/* Clock mode */}
      <td className="px-6 py-4 text-right">
        <div
          role="group"
          aria-label={`${label} clock`}
          className="inline-flex rounded-lg border border-border bg-page p-1"
        >
          {CLOCK_OPTIONS.map((option) => {
            const selected = effectiveClock === option.value;
            return (
              <button
                key={option.value}
                type="button"
                title={option.title}
                aria-pressed={selected}
                disabled={controlsDisabled}
                onClick={() => handleClockSelect(option.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 ${
                  selected ? 'bg-white text-primary shadow-xs' : 'text-muted-slate hover:text-dark-slate'
                } ${controlsDisabled ? '' : 'cursor-pointer'}`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </td>
    </tr>
  );
}

/** Table shell shared by the system windows and a branch's override windows. */
function WindowTable({ children, dimmed = false }) {
  return (
    <div className={`overflow-x-auto transition-opacity ${dimmed ? 'opacity-60' : ''}`}>
      <table className="w-full min-w-[700px] text-left">
        <thead className="bg-page border-y border-border">
          <tr className="text-[11px] font-bold uppercase tracking-wider text-th-header">
            <th scope="col" className="px-6 py-3 font-bold">Priority</th>
            <th scope="col" className="px-4 py-3 font-bold">Step-Up Window</th>
            <th scope="col" className="px-4 py-3 font-bold">Reminder Timing</th>
            <th scope="col" className="px-6 py-3 font-bold text-right">Clock</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

/** Card with a header row (title, description, optional right side) and a body. */
function SettingsCard({ title, description, aside, children, className = '', testId }) {
  return (
    <section
      className={`rounded-2xl border border-border bg-white shadow-sm overflow-hidden ${className}`}
      data-testid={testId}
    >
      <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 px-6 py-5">
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-bold text-dark-slate">{title}</h3>
          {description && <p className="text-xs text-muted-slate max-w-2xl leading-relaxed">{description}</p>}
        </div>
        {aside && <div className="shrink-0">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

/** Unified 3-step escalation lifecycle with aligned marker and concrete timing example. */
function EscalationFlow({ percent, enabled, example }) {
  const stages = [
    {
      step: '1',
      icon: UserCheck,
      title: 'Escalated to Team Lead',
      detail: 'Countdown begins.',
      tone: 'bg-brand-bg text-primary',
    },
    {
      step: '2',
      icon: Bell,
      title: `Reminder at ${percent}%`,
      detail: 'Early warning sent.',
      tone: 'bg-amber-50 text-amber-600',
    },
    {
      step: '3',
      icon: ArrowUpRight,
      title: 'Step Up to Branch Admin',
      detail: 'Auto-escalates at 100%.',
      tone: 'bg-primary text-white',
    },
  ];

  const exampleReminderMins =
    example && validMinutes(example.minutes)
      ? Math.round((Number(example.minutes) * percent) / 100)
      : null;
  const exampleRemainingMins =
    exampleReminderMins !== null ? Math.max(0, Number(example.minutes) - exampleReminderMins) : null;

  return (
    <div className={`px-6 pb-6 transition-opacity ${enabled ? '' : 'opacity-50'}`} data-testid="escalation-flow">
      <div className="rounded-xl border border-border bg-page/70 p-4 flex flex-col gap-4">
        <ol className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {stages.map((stage, index) => {
            const Icon = stage.icon;
            return (
              <li key={stage.step} className="flex items-center gap-3 min-w-0">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${stage.tone}`}>
                  <Icon className="w-4 h-4" />
                </span>
                <div className="flex flex-col min-w-0 flex-1">
                  <span className="text-xs font-semibold text-dark-slate truncate">{stage.title}</span>
                  <span className="text-[11px] text-muted-slate truncate">{stage.detail}</span>
                </div>
                {index < stages.length - 1 && (
                  <ArrowRight className="hidden md:block w-4 h-4 text-slate-300 shrink-0" />
                )}
              </li>
            );
          })}
        </ol>

        <div>
          <div className="relative h-2.5 rounded-full bg-slate-200/80 overflow-visible" aria-hidden="true">
            <div
              className="absolute inset-y-0 left-0 rounded-l-full bg-primary/25 transition-all duration-150"
              style={{ width: `${percent}%` }}
            />
            <div
              className="absolute inset-y-0 right-0 rounded-r-full bg-amber-400/25 transition-all duration-150"
              style={{ left: `${percent}%` }}
            />
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 flex flex-col items-center transition-all duration-150"
              style={{ left: `${percent}%` }}
            >
              <span className="h-4 w-4 rounded-full border-2 border-white bg-amber-500 shadow-xs" />
            </div>
            <span className="absolute right-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-primary" />
          </div>

          <div className="relative mt-2 flex justify-between text-[11px] font-semibold text-muted-slate tabular-nums">
            <span>0% · Escalated</span>
            <span
              className="hidden sm:inline-block -translate-x-1/2 text-amber-700"
              style={{ position: 'absolute', left: `${percent}%` }}
            >
              {percent}% · Reminder
            </span>
            <span>100% · Step Up</span>
          </div>
        </div>

        {enabled && exampleReminderMins !== null && exampleRemainingMins > 0 && (
          <p className="text-xs text-muted-slate border-t border-border pt-3">
            Example for <strong className="text-dark-slate">{example.label}</strong> ({formatDuration(example.minutes)}):
            reminder sent <strong className="text-dark-slate">after {formatDuration(exampleReminderMins)}</strong> (
            {formatDuration(exampleRemainingMins)} before step-up).
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * SuperAdmin > SLA & Escalation > Escalation: when a team lead does nothing with an escalation,
 * how long until it moves to the branch admin on its own. Branch overrides are edited per branch
 * on the Branch SLAs & Escalation tab; this tab lists them and links there.
 */
export default function EscalationStepUpPanel({
  businessHours,
  onOpenBusinessHours,
  onManageBranchOverrides,
}) {
  const {
    loading,
    priorities,
    branchName,
    form,
    errors,
    isDirty,
    saving,
    resetting,
    update,
    discard,
    save,
    reset,
  } = useEscalationStepUpConfig();
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const businessHoursSummary = useMemo(
    () => formatBusinessHoursSummary(businessHours),
    [businessHours]
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-6" data-testid="escalation-step-up-skeleton">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const pctValue = clampPercent(form.reminder_percent);
  const branchOverrides = Object.entries(form.branches);
  const firstPriority = priorities[0];
  const exampleTarget = firstPriority
    ? { label: firstPriority.name, minutes: form.priorities[firstPriority.id]?.minutes }
    : { label: 'Default', minutes: form.fallback?.minutes };

  const handleReset = async () => {
    if (await reset()) setConfirmResetOpen(false);
  };

  const applyClockToAll = (clockValue) => {
    if (!form.enabled) return;
    const nextPriorities = {};
    Object.entries(form.priorities).forEach(([pid, row]) => {
      nextPriorities[pid] = { ...row, clock: clockValue };
    });
    update({
      priorities: nextPriorities,
      fallback: { ...form.fallback, clock: clockValue },
    });
  };

  return (
    <div className="flex flex-col gap-6" data-testid="escalation-step-up-panel">
      {/* Page header */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-xl font-bold text-dark-slate">Escalation</h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                form.enabled
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${form.enabled ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              {form.enabled ? 'Active' : 'Paused'}
            </span>
            {isDirty && (
              <span className="inline-flex items-center rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
                Unsaved changes
              </span>
            )}
          </div>
          <p className="text-sm text-muted-slate max-w-3xl">
            When a team lead takes no action on an escalated ticket within the window, it steps up to the branch admin automatically.
            Changes apply only to escalations started after you save.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setConfirmResetOpen(true)}
            disabled={resetting || saving}
            className="gap-2 cursor-pointer text-muted-slate"
          >
            {resetting ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
            <span>Reset to Defaults</span>
          </Button>
          {isDirty && (
            <Button variant="outline" size="sm" onClick={discard} disabled={saving || resetting} className="gap-2 cursor-pointer">
              <Undo2 className="w-4 h-4" />
              <span>Discard</span>
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => save('Escalation settings saved. They apply to escalations started from now on.')}
            disabled={saving || resetting || !isDirty}
            className="gap-2 cursor-pointer px-4"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save Changes</span>
          </Button>
        </div>
      </div>

      {/* Policy: on/off, reminder point, and the lifecycle preview */}
      <SettingsCard
        title="Step-Up Policy"
        description="Control whether unattended escalations step up automatically and when the team lead receives a warning."
      >
        <div className="divide-y divide-border border-t border-border">
          <div className="flex items-center justify-between gap-4 px-6 py-4">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-semibold text-dark-slate">Automatic Step Up</span>
              <span className="text-xs text-muted-slate">
                Switching this off stops every running countdown on the next scheduler run.
              </span>
            </div>
            <Switch
              checked={form.enabled}
              onCheckedChange={(checked) => update({ enabled: checked })}
              aria-label="Automatic step up enabled"
            />
          </div>

          {!form.enabled && (
            <div className="px-6 py-4">
              <PersistentBanner
                variant="warning"
                title="Automatic step-up is paused"
                message="Tickets escalated to a team lead will stay with the team lead until re-enabled. Existing countdowns stop on the next scheduler run."
              />
            </div>
          )}

          <div className="flex flex-col gap-5 pt-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-6">
              <div className="flex flex-col gap-1 max-w-md">
                <label htmlFor="escalation-reminder-percent" className="text-sm font-semibold text-dark-slate">
                  Reminder point
                </label>
                <span className="text-xs text-muted-slate">
                  Percentage of the step-up window that passes before the team lead is warned ({MIN_REMINDER}%–{MAX_REMINDER}%).
                </span>
              </div>

              <div className="flex flex-col items-start lg:items-end gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-border bg-page p-1" role="group" aria-label="Reminder point presets">
                    {REMINDER_PRESETS.map((preset) => {
                      const selected = String(form.reminder_percent).trim() === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          disabled={!form.enabled}
                          aria-pressed={selected}
                          onClick={() => update({ reminder_percent: preset })}
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
                            selected ? 'bg-primary text-white shadow-xs' : 'text-muted-slate hover:text-dark-slate'
                          } ${form.enabled ? 'cursor-pointer' : ''}`}
                        >
                          {preset}%
                        </button>
                      );
                    })}
                  </div>

                  <div className="relative flex items-center shrink-0">
                    <Input
                      id="escalation-reminder-percent"
                      inputMode="numeric"
                      disabled={!form.enabled}
                      value={form.reminder_percent}
                      onChange={(e) => update({ reminder_percent: e.target.value.replace(/[^\d]/g, '') })}
                      error={Boolean(errors.reminder_percent)}
                      aria-invalid={Boolean(errors.reminder_percent)}
                      className="w-20 pr-7 h-9 text-sm font-semibold tabular-nums text-center"
                    />
                    <span className="pointer-events-none absolute right-2.5 text-xs font-semibold text-muted-slate">%</span>
                  </div>
                </div>
                {errors.reminder_percent && (
                  <p role="alert" className="text-xs font-medium text-destructive">
                    {errors.reminder_percent}
                  </p>
                )}
              </div>
            </div>

            <EscalationFlow percent={pctValue} enabled={form.enabled} example={exampleTarget} />
          </div>
        </div>
      </SettingsCard>

      {/* System-wide step-up windows */}
      <SettingsCard
        title="Step-Up Windows"
        description="Set how long the team lead has per priority before an unattended ticket steps up."
        aside={
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1.5 text-xs text-muted-slate">
              <span className="font-medium">Set all clocks:</span>
              <div className="inline-flex rounded-lg border border-border bg-page p-0.5">
                {CLOCK_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    disabled={!form.enabled}
                    onClick={() => applyClockToAll(option.value)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold text-dark-slate hover:bg-white hover:text-primary transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      form.enabled ? 'cursor-pointer' : ''
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-page border border-border px-3 py-1 text-xs font-medium text-muted-slate">
              <Info className="w-3.5 h-3.5 text-accent" />
              15 mins – 7 days
            </span>
          </div>
        }
        className={form.enabled ? '' : 'opacity-70'}
      >
        {businessHoursSummary && (
          <div
            className={`mx-6 mb-4 rounded-xl border px-4 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              businessHoursSummary.enabled
                ? 'border-blue-100 bg-blue-50/80 text-blue-900'
                : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
            data-testid="escalation-business-hours-note"
          >
            <div className="flex items-start gap-2">
              <Clock className="w-4 h-4 shrink-0 mt-0.5 text-accent" />
              <p className="leading-relaxed">
                {businessHoursSummary.enabled ? (
                  <>
                    <strong>24/7</strong> counts every minute. <strong>Business hrs</strong> pauses outside{' '}
                    <strong>{businessHoursSummary.text}</strong>.
                  </>
                ) : (
                  businessHoursSummary.text
                )}
              </p>
            </div>
            {onOpenBusinessHours && (
              <button
                type="button"
                onClick={onOpenBusinessHours}
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:text-accent hover:underline shrink-0 cursor-pointer"
              >
                <span>Edit Business Hours</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        <WindowTable dimmed={!form.enabled}>
          {priorities.map((p) => (
            <WindowRow
              key={p.id}
              idPrefix={`escalation-priority-${p.id}`}
              label={p.name}
              priorityColor={p.color}
              row={form.priorities[p.id]}
              reminderPercent={form.reminder_percent}
              active={form.enabled}
              controlsDisabled={!form.enabled}
              error={errors[`priorities.${p.id}.minutes`]}
              onChange={(row) => update({ priorities: { ...form.priorities, [p.id]: row } })}
            />
          ))}
          <WindowRow
            idPrefix="escalation-fallback"
            label="Any other priority"
            subtitle="Fallback for custom or unlisted priorities"
            isFallback
            row={form.fallback}
            reminderPercent={form.reminder_percent}
            active={form.enabled}
            controlsDisabled={!form.enabled}
            error={errors['fallback.minutes']}
            onChange={(row) => update({ fallback: row })}
          />
        </WindowTable>
      </SettingsCard>

      {/* Branch overrides summary; editing lives on the Branch SLAs & Escalation tab */}
      <SettingsCard
        testId="escalation-branch-overrides-summary"
        title="Branch Overrides"
        description="Branches can customize these windows or pause automatic step-up. Overrides are managed per branch under Branch SLAs & Escalation."
        aside={
          onManageBranchOverrides && (
            <Button variant="outline" size="sm" onClick={() => onManageBranchOverrides(null)} className="gap-2 cursor-pointer">
              <Building2 className="w-4 h-4" />
              <span>Manage Branch Overrides</span>
            </Button>
          )
        }
      >
        {branchOverrides.length === 0 ? (
          <div className="border-t border-border px-6 py-5 text-sm text-muted-slate">
            No branch overrides. Every branch uses the system-wide windows above.
          </div>
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {branchOverrides.map(([branchId, override]) => {
              const customCount = Object.values(override.priorities).filter(
                (entry) => String(entry?.minutes ?? '').trim() !== ''
              ).length;
              return (
                <li key={branchId} className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="w-4 h-4 text-primary shrink-0" />
                    <span className="text-sm font-semibold text-dark-slate truncate">{branchName(branchId)}</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-xs text-muted-slate">
                      {customCount === 0
                        ? 'Inherits all windows'
                        : `${customCount} custom ${customCount === 1 ? 'window' : 'windows'}`}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        override.enabled
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                    >
                      {override.enabled ? 'Active' : 'Paused'}
                    </span>
                    {onManageBranchOverrides && (
                      <button
                        type="button"
                        onClick={() => onManageBranchOverrides(branchId)}
                        className="text-xs font-semibold text-primary hover:text-accent hover:underline cursor-pointer"
                      >
                        Edit
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsCard>

      <ConfirmationModal
        isOpen={confirmResetOpen}
        onClose={() => setConfirmResetOpen(false)}
        onConfirm={handleReset}
        variant="warning"
        title="Reset Escalation Settings?"
        description="This restores the default reminder point, system-wide step-up windows, and removes any custom branch overrides."
        confirmLabel="Reset to Defaults"
        cancelLabel="Cancel"
        loading={resetting}
      />
    </div>
  );
}

/**
 * One branch's escalation step-up override, shown as the Escalation step of the Branch SLAs &
 * Escalation tab. Without an override the branch follows the system windows; with one, each
 * priority can keep the system value (blank) or set its own, and step-up can be paused.
 */
export function BranchEscalationOverride({ branchId, branchName: branchLabel }) {
  const {
    loading,
    priorities,
    form,
    errors,
    isDirty,
    saving,
    resetting,
    updateBranch,
    removeBranch,
    discard,
    save,
  } = useEscalationStepUpConfig();

  if (loading) {
    return (
      <div className="flex flex-col gap-4" data-testid="branch-escalation-skeleton">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (branchId === null || branchId === undefined || branchId === '') {
    return (
      <div className="rounded-xl border border-dashed border-border bg-page px-6 py-8 text-center text-sm text-muted-slate">
        Choose a branch above to manage its escalation override.
      </div>
    );
  }

  const key = String(branchId);
  const override = form.branches[key];
  const name = branchLabel || `Branch #${key}`;
  const customCount = override
    ? Object.values(override.priorities).filter((entry) => String(entry?.minutes ?? '').trim() !== '').length
    : 0;

  const actions = (
    <div className="flex items-center gap-2 flex-wrap">
      {isDirty && (
        <Button variant="outline" size="sm" onClick={discard} disabled={saving || resetting} className="gap-2 cursor-pointer">
          <Undo2 className="w-4 h-4" />
          <span>Discard</span>
        </Button>
      )}
      <Button
        size="sm"
        onClick={() => save(`Escalation override for ${name} saved. It applies to escalations started from now on.`)}
        disabled={saving || resetting || !isDirty}
        className="gap-2 cursor-pointer"
      >
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
        <span>Save Escalation</span>
      </Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-6" data-testid="branch-escalation-override">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-bold text-dark-slate flex items-center gap-2">
              <Clock className="w-4 h-4 text-primary" />
              3. Escalation Step-Up
            </h3>
            {override ? (
              <span className="inline-flex items-center rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                Branch Override
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-border bg-page px-2.5 py-0.5 text-xs font-semibold text-muted-slate">
                Using System Windows
              </span>
            )}
            {isDirty && (
              <span className="inline-flex items-center rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
                Unsaved changes
              </span>
            )}
          </div>
          <p className="text-xs text-muted-slate max-w-2xl">
            How long a team lead at {name} has to act on an escalated ticket before it steps up to the branch admin.
            Leave a window blank to keep the system value.
          </p>
        </div>
        {actions}
      </div>

      {!form.enabled && (
        <PersistentBanner
          variant="warning"
          title="Automatic step-up is paused system wide"
          message="Branch settings take effect once automatic step-up is switched back on under SLA & Escalation → Escalation."
        />
      )}

      {!override ? (
        <div className="rounded-xl border border-dashed border-border bg-page px-6 py-8 flex flex-col items-center gap-2 text-center">
          <Building2 className="w-6 h-6 text-muted-slate" />
          <p className="text-sm font-semibold text-dark-slate">{name} follows the system-wide step-up windows</p>
          <p className="text-xs text-muted-slate max-w-md">
            Add an override to give this branch its own windows or to pause automatic step-up here only.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => updateBranch(key, { enabled: true, priorities: {} })}
            className="gap-2 cursor-pointer mt-2"
          >
            <span>Add Branch Override</span>
          </Button>
        </div>
      ) : (
        <section
          className="rounded-2xl border border-border bg-white shadow-sm overflow-hidden"
          data-testid={`escalation-branch-${key}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
            <div className="flex items-center gap-4">
              <Switch
                checked={override.enabled}
                onCheckedChange={(checked) => updateBranch(key, { enabled: checked })}
                aria-label={`Automatic step up for ${name}`}
              />
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-dark-slate">
                  Automatic step up {override.enabled ? 'on' : 'paused'} for {name}
                </span>
                <span className="text-xs text-muted-slate">
                  {customCount === 0
                    ? 'Every window inherits the system value.'
                    : `${customCount} custom ${customCount === 1 ? 'window' : 'windows'}; the rest inherit.`}
                </span>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => removeBranch(key)}
              className="gap-2 cursor-pointer text-destructive hover:text-destructive hover:bg-red-50"
              aria-label={`Remove override for ${name}`}
            >
              <RotateCcw className="w-4 h-4" />
              <span>Revert to System</span>
            </Button>
          </div>

          {!override.enabled && (
            <div className="px-6 py-2 bg-amber-50 border-t border-amber-200 text-xs text-amber-800 font-medium">
              Escalated tickets at {name} stay with the team lead until step-up is switched back on.
            </div>
          )}

          <WindowTable dimmed={!override.enabled}>
            {priorities.map((p) => {
              const systemRow = form.priorities[p.id] || form.fallback;
              const row = override.priorities[p.id] || { minutes: '', clock: systemRow.clock || 'wall' };
              return (
                <WindowRow
                  key={p.id}
                  idPrefix={`escalation-branch-${key}-${p.id}`}
                  label={p.name}
                  priorityColor={p.color}
                  row={row}
                  systemRow={systemRow}
                  reminderPercent={form.reminder_percent}
                  active={form.enabled && override.enabled}
                  controlsDisabled={!override.enabled}
                  placeholder={formatDuration(systemRow.minutes) || `${systemRow.minutes}m`}
                  error={errors[`branches.${key}.priorities.${p.id}.minutes`]}
                  onChange={(next) => updateBranch(key, { priorities: { ...override.priorities, [p.id]: next } })}
                  onResetOverride={() => {
                    const nextPriorities = { ...override.priorities };
                    delete nextPriorities[p.id];
                    updateBranch(key, { priorities: nextPriorities });
                  }}
                />
              );
            })}
          </WindowTable>

          {errors[`branches.${key}`] && (
            <p role="alert" className="px-6 py-2 text-xs font-medium text-destructive">
              {errors[`branches.${key}`]}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
