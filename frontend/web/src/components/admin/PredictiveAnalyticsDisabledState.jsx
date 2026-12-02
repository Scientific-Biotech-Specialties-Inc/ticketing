import React from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { PauseCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Rendered when someone visits a predictive analytics tab/route directly while the
 * Super Admin has turned off Predictive Analytics in System Settings.
 */
export default function PredictiveAnalyticsDisabledState({
  onBackToOverview,
  isSuperAdmin = false,
  settingsPath = '/superadmin/settings?tab=data',
}) {
  const inRouter = useInRouterContext();

  return (
    <div
      role="status"
      className="bg-card rounded-2xl border border-border p-8 text-center shadow-xs space-y-4 max-w-xl mx-auto my-6"
    >
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 border border-amber-200">
        <PauseCircle className="w-6 h-6" />
      </div>
      <div className="space-y-1.5">
        <h2 className="text-base sm:text-lg font-bold text-slate-dark">Predictive Analytics is disabled</h2>
        <p className="text-xs sm:text-sm text-slate-muted leading-relaxed">
          Predictive Analytics has been turned off by the system administrator. Operational dashboards and standard reports remain available.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
        {typeof onBackToOverview === 'function' && (
          <Button type="button" variant="outline" size="sm" onClick={onBackToOverview}>
            Return to Overview
          </Button>
        )}
        {isSuperAdmin && inRouter && (
          <Button asChild size="sm">
            <Link to={settingsPath}>Open Data &amp; Integrations Settings</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
