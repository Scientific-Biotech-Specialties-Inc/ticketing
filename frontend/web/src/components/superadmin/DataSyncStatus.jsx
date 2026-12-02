import React from 'react';
import { Link } from 'react-router-dom';
import { InfoTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export const DATA_SETTINGS_PATH = '/superadmin/settings?tab=data';

const DOT_CLASS = {
  healthy: 'bg-emerald-500',
  stale: 'bg-amber-500',
  failed: 'bg-rose-500',
  paused: 'bg-slate-400',
  unknown: 'bg-slate-300',
};

const STATE_TEXT = {
  healthy: 'Synced within the expected interval',
  stale: 'Data is older than the expected sync interval',
  failed: 'The last sync failed',
  paused: 'Predictive forecasting is disabled by the system administrator',
  unknown: 'Sync status could not be loaded',
};

function formatSyncTime(iso) {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return sameDay ? time : `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

function formatFullDateTime(iso) {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Compact data freshness indicator: status dot + time of the last successful sync (not the current time).
 * Green within the expected interval, amber when stale, red when the last sync failed.
 */
export default function DataSyncStatus({ status, error, settingsPath = DATA_SETTINGS_PATH, predictiveEnabled = true, className }) {
  if (!status && !error) return null;

  if (!predictiveEnabled || status?.predictive_enabled === false) {
    return (
      <div className={cn('flex items-center gap-2 text-xs text-slate-muted', className)} data-testid="data-sync-status" data-state="paused">
        <InfoTooltip content="Predictive Analytics is currently disabled in System Settings. Scheduled forecast runs are paused.">
          <span tabIndex={0} className="inline-flex items-center gap-2 rounded cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-accent">
            <span className="h-2 w-2 rounded-full shrink-0 bg-slate-400" aria-hidden="true" />
            <span className="whitespace-nowrap">Forecasting paused</span>
          </span>
        </InfoTooltip>
      </div>
    );
  }

  const state = error || !status ? 'unknown' : status.state || 'unknown';
  const syncedAt = status?.last_synced_at || null;

  let label;
  if (state === 'unknown') label = 'Sync status unavailable';
  else if (state === 'failed') label = 'Sync failed';
  else if (syncedAt) label = `Data synced ${formatSyncTime(syncedAt)}`;
  else label = 'Not synced yet';

  const tooltipLines = [STATE_TEXT[state]];
  if (syncedAt) tooltipLines.push(`Last successful sync: ${formatFullDateTime(syncedAt)}`);
  if (state === 'failed' && status?.last_failed_at) tooltipLines.push(`Failed: ${formatFullDateTime(status.last_failed_at)}`);
  if (state === 'failed' && status?.last_error) tooltipLines.push(status.last_error);

  return (
    <div className={cn('flex items-center gap-2 text-xs text-slate-muted', className)} data-testid="data-sync-status" data-state={state}>
      <InfoTooltip
        content={
          <span className="flex flex-col gap-0.5">
            {tooltipLines.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </span>
        }
      >
        <span tabIndex={0} className="inline-flex items-center gap-2 rounded cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-accent">
          <span className={cn('h-2 w-2 rounded-full shrink-0', DOT_CLASS[state])} aria-hidden="true" />
          <span className="sr-only">{STATE_TEXT[state]}. </span>
          <span className="whitespace-nowrap">{label}</span>
        </span>
      </InfoTooltip>
      {state === 'failed' && (
        <>
          <span aria-hidden="true">·</span>
          <Link to={settingsPath} className="font-medium text-accent hover:underline whitespace-nowrap">
            View details
          </Link>
        </>
      )}
    </div>
  );
}
