import React, { useEffect, useState } from 'react';
import { TrendingUp, Globe, CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  getPredictiveAnalyticsConfig,
  updatePredictiveAnalyticsConfig,
  resetPredictiveAnalyticsConfig,
} from '@/services/configurationService';

/**
 * Super Admin toggle for Predictive Analytics (Settings -> Data & Integrations).
 */
export default function PredictiveAnalyticsSettingsPanel({
  onSuccess,
  onError,
  onConfirm,
  onCloseConfirm,
}) {
  const [enabled, setEnabled] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    getPredictiveAnalyticsConfig()
      .then((cfg) => {
        if (mounted && typeof cfg?.enabled === 'boolean') {
          setEnabled(cfg.enabled);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setIsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const persist = async (nextEnabled) => {
    setIsSaving(true);
    try {
      const updated = await updatePredictiveAnalyticsConfig(nextEnabled);
      const saved = typeof updated?.enabled === 'boolean' ? updated.enabled : Boolean(nextEnabled);
      setEnabled(saved);
      if (saved) {
        onSuccess?.(
          'Predictive Analytics Enabled',
          'Predictive Analytics tabs, forecast reports, and scheduled forecast calculations are now active.'
        );
      } else {
        onSuccess?.(
          'Predictive Analytics Disabled',
          'Predictive Analytics is now disabled. Predictive tabs, forecast reports, and scheduled forecast runs are paused.'
        );
      }
    } catch (err) {
      onError?.(
        'Update Failed',
        err?.response?.data?.message || 'Unable to update predictive analytics configuration.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelect = (nextEnabled) => {
    if (isLoading || isSaving || nextEnabled === enabled) return;
    if (!nextEnabled && typeof onConfirm === 'function') {
      onConfirm(
        'Disable Predictive Analytics?',
        'Disabling Predictive Analytics will hide the Predictive Analytics tab across Super Admin and Branch Admin dashboards, remove the Predictive Risk & Forecasting Model report, and pause scheduled forecast runs. Existing historical forecast data will be preserved.',
        () => {
          onCloseConfirm?.();
          persist(false);
        },
        {
          confirmText: 'Disable Predictive Analytics',
          confirmClassName: 'bg-amber-600 hover:bg-amber-700',
        }
      );
      return;
    }
    persist(nextEnabled);
  };

  const handleReset = async () => {
    if (isLoading || isSaving) return;
    setIsSaving(true);
    try {
      const updated = await resetPredictiveAnalyticsConfig();
      const saved = typeof updated?.enabled === 'boolean' ? updated.enabled : true;
      setEnabled(saved);
      onSuccess?.(
        'Predictive Analytics Restored',
        'Predictive Analytics configuration has been restored to default (Enabled).'
      );
    } catch (err) {
      onError?.(
        'Reset Failed',
        err?.response?.data?.message || 'Unable to reset predictive analytics configuration.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="section-predictive-analytics-heading"
      className="rounded-2xl border border-gray-200 bg-white p-6 sm:p-7 shadow-xs"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-gray-100 gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#252578]/10 text-[#252578]">
            <TrendingUp size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="section-predictive-analytics-heading" className="text-base sm:text-lg font-bold text-gray-900">
                Predictive Analytics
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2.5 py-0.5 text-xs font-semibold text-purple-700 border border-purple-200">
                <Globe size={11} className="shrink-0" />
                System-Wide / Analytics
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Enable or disable ticket volume forecasting, recurring issue predictions, and predictive risk reports across all dashboards.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 border border-blue-200 self-start sm:self-auto">
          Independent Save
        </span>
      </div>

      <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          type="button"
          disabled={isLoading || isSaving}
          onClick={() => handleSelect(true)}
          aria-pressed={enabled === true}
          className={`text-left rounded-2xl border p-5 transition-all cursor-pointer select-none flex flex-col justify-between disabled:opacity-60 ${
            enabled
              ? 'border-[#252578] bg-[#252578]/5 shadow-sm ring-1 ring-[#252578]'
              : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50'
          }`}
        >
          <div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 border border-emerald-200">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                Active Feature
              </span>
              {enabled && (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-[#252578]">
                  <CheckCircle2 size={16} className="text-[#252578]" />
                  Enabled
                </span>
              )}
            </div>
            <h3 className="text-base font-bold text-gray-900 mt-3">Enabled · Full Insights</h3>
            <p className="text-xs text-gray-500 mt-1.5 leading-relaxed">
              Shows Predictive Analytics tabs on Super Admin and Admin dashboards, enables the Predictive Risk report, and runs scheduled daily forecasts.
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs text-gray-400">
            <span>Forecasting &amp; trend models active</span>
            <span className="font-semibold text-emerald-600">Default</span>
          </div>
        </button>

        <button
          type="button"
          disabled={isLoading || isSaving}
          onClick={() => handleSelect(false)}
          aria-pressed={enabled === false}
          className={`text-left rounded-2xl border p-5 transition-all cursor-pointer select-none flex flex-col justify-between disabled:opacity-60 ${
            !enabled
              ? 'border-amber-400 bg-amber-50/30 shadow-sm ring-1 ring-amber-400'
              : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50'
          }`}
        >
          <div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 border border-amber-200">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Paused
              </span>
              {!enabled && (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-700">
                  <CheckCircle2 size={16} className="text-amber-600" />
                  Disabled
                </span>
              )}
            </div>
            <h3 className="text-base font-bold text-gray-900 mt-3 flex items-center gap-2">
              Disabled · Paused
              <AlertTriangle size={16} className="text-amber-600 shrink-0" />
            </h3>
            <p className="text-xs text-gray-500 mt-1.5 leading-relaxed">
              Hides Predictive Analytics tabs and Predictive Risk reports, blocks predictive API endpoints, and pauses nightly forecast ETL runs. Historical data is preserved.
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs text-gray-400">
            <span>Forecasting paused</span>
            <span className="font-semibold text-amber-600">Requires Confirmation</span>
          </div>
        </button>
      </div>

      <div className="mt-5 flex items-center justify-between gap-3 pt-4 border-t border-border flex-wrap">
        <p className="text-xs text-slate-muted">
          {enabled
            ? 'Predictive analytics is currently active across Super Admin and Branch Admin portals.'
            : 'Predictive analytics is currently disabled. Historical forecast tables remain intact.'}
        </p>
        {!enabled && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isLoading || isSaving}
            onClick={handleReset}
            className="text-xs text-slate-muted hover:text-slate-dark"
          >
            <RotateCcw size={13} />
            Restore Default (Enabled)
          </Button>
        )}
      </div>
    </section>
  );
}
