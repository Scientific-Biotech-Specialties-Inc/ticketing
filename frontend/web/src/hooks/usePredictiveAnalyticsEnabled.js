import { useCallback, useEffect, useState } from 'react';
import echo from '@/services/echo';
import {
  getCachedPredictiveAnalyticsConfig,
  getPredictiveAnalyticsConfig,
  setCachedPredictiveAnalyticsConfig,
} from '@/services/configurationService';

/**
 * Subscribes to the global predictive_analytics toggle and keeps open dashboards/reports
 * synchronized via window events and Reverb broadcasts.
 */
export default function usePredictiveAnalyticsEnabled() {
  const initialCached = getCachedPredictiveAnalyticsConfig();
  const [enabled, setEnabled] = useState(() => (initialCached ? initialCached.enabled : true));
  const [loading, setLoading] = useState(() => initialCached === null);

  const reload = useCallback(async () => {
    try {
      const cfg = await getPredictiveAnalyticsConfig();
      if (typeof cfg?.enabled === 'boolean') {
        setEnabled(cfg.enabled);
      }
    } catch {
      // Keep cached/default value when configuration-service is unavailable.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();

    const handleLocalUpdate = (event) => {
      const next = event?.detail?.enabled;
      if (typeof next === 'boolean') {
        setEnabled(next);
      }
    };
    window.addEventListener('predictive_analytics_config_updated', handleLocalUpdate);

    const channels = ['ticket-config', 'ticket-updates'];
    const eventNames = ['predictive.analytics.config.updated', '.predictive.analytics.config.updated'];
    const subscriptions = [];

    channels.forEach((channelName) => {
      try {
        const channel = echo?.channel?.(channelName);
        if (!channel?.listen) return;
        eventNames.forEach((eventName) => {
          const handler = (payload) => {
            const next = payload?.value?.enabled ?? payload?.enabled;
            if (typeof next === 'boolean') {
              setCachedPredictiveAnalyticsConfig({ enabled: next });
              setEnabled(next);
            }
          };
          channel.listen(eventName, handler);
          subscriptions.push({ channel, eventName, handler });
        });
      } catch {
        // Ignore socket subscription failures in environments without Reverb.
      }
    });

    return () => {
      window.removeEventListener('predictive_analytics_config_updated', handleLocalUpdate);
      subscriptions.forEach(({ channel, eventName, handler }) => {
        try {
          channel?.stopListening?.(eventName, handler);
        } catch {
          // ignore
        }
      });
    };
  }, [reload]);

  return { enabled, loading, reload };
}
