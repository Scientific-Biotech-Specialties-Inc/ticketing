import React, { useState } from 'react';
import { Database, RefreshCw, Cpu, Loader2, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { triggerEtlSync } from '@/services/ticketService';
import useEtlSyncStatus from '@/hooks/useEtlSyncStatus';
import usePredictiveAnalyticsEnabled from '@/hooks/usePredictiveAnalyticsEnabled';
import { formatDisplayDate } from '@/utils/dateUtils';

const STATE_BADGE = {
  healthy: { variant: 'medium-success', label: 'Healthy' },
  stale: { variant: 'medium-warning', label: 'Stale' },
  failed: { variant: 'medium-destructive', label: 'Failed' },
};

/**
 * Data pipeline controls (Settings → Data & Integrations): sync status plus incremental and full ETL runs.
 * analytics-service runs the sync and clears only its own report caches; dashboards pick up fresh figures
 * on their next load.
 */
export default function EtlPipelinePanel() {
  const { status, error: statusError, reload } = useEtlSyncStatus({ refreshMs: 0 });
  const { enabled: predictiveEnabled } = usePredictiveAnalyticsEnabled();
  const [running, setRunning] = useState(null);
  const [message, setMessage] = useState(null);

  const isPredictivePaused = !predictiveEnabled || status?.predictive_enabled === false;

  const run = async (fullSync) => {
    setRunning(fullSync ? 'full' : 'incremental');
    setMessage(null);
    try {
      const data = await triggerEtlSync({ full_sync: fullSync, branch_id: 'all' });
      if (data?.status === 'success') {
        setMessage({ type: 'success', text: `Sync complete. Processed ${data.records_processed ?? 0} records in ${data.duration_ms ?? 0} ms.` });
      } else {
        setMessage({ type: 'error', text: data?.message || data?.error || 'The sync did not report success.' });
      }
    } catch (err) {
      setMessage({ type: 'error', text: err?.response?.data?.message || err?.message || 'The sync request failed.' });
    } finally {
      setRunning(null);
      reload();
    }
  };

  const badge = status ? STATE_BADGE[status.state] : null;

  return (
    <section aria-labelledby="section-data-heading" className="rounded-2xl border border-border bg-card p-6 shadow-xs space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-border gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Database size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="section-data-heading" className="text-base font-bold text-slate-dark">Data Pipeline (ETL)</h2>
              {isPredictivePaused ? (
                <Badge variant="medium-warning" size="sm">Paused</Badge>
              ) : (
                badge && <Badge variant={badge.variant} size="sm">{badge.label}</Badge>
              )}
            </div>
            <p className="text-xs text-slate-muted">
              Refreshes the reporting data behind the dashboards. Runs automatically every {status?.expected_interval_hours ?? 24} hours.
            </p>
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
        <div className="rounded-lg border border-border bg-page p-4">
          <dt className="text-slate-muted font-medium">Last successful sync</dt>
          <dd className="mt-1 font-semibold text-slate-dark">
            {statusError ? 'Unavailable' : status?.last_synced_at ? formatDisplayDate(status.last_synced_at) : 'Never'}
          </dd>
        </div>
        <div className="rounded-lg border border-border bg-page p-4">
          <dt className="text-slate-muted font-medium">Last failed sync</dt>
          <dd className="mt-1 font-semibold text-slate-dark">
            {statusError ? 'Unavailable' : status?.last_failed_at ? formatDisplayDate(status.last_failed_at) : 'None'}
          </dd>
        </div>
      </dl>

      {status?.state === 'failed' && status?.last_error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">The last sync failed</p>
            <p className="mt-1 break-words">{status.last_error}</p>
          </div>
        </div>
      )}

      {isPredictivePaused && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-semibold">Forecasting pipeline is paused</p>
            <p className="mt-1">Predictive Analytics is currently disabled. Enable it above to run manual or scheduled forecast ETL syncs.</p>
          </div>
        </div>
      )}

      {message && (
        <p role="status" className={message.type === 'success' ? 'text-xs font-medium text-emerald-700' : 'text-xs font-medium text-destructive'}>
          {message.text}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" className="text-xs gap-2" disabled={Boolean(running) || isPredictivePaused} onClick={() => run(false)}>
          {running === 'incremental' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-accent" />}
          Run Incremental ETL
        </Button>
        <Button size="sm" className="text-xs gap-2" disabled={Boolean(running) || isPredictivePaused} onClick={() => run(true)}>
          {running === 'full' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
          Full ETL Sync
        </Button>
      </div>
    </section>
  );
}
