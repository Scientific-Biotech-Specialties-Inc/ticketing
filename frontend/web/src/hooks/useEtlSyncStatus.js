import { useCallback, useEffect, useState } from 'react';
import { getEtlSyncStatus } from '@/services/ticketService';

/**
 * Last data sync status from analytics-service, refreshed on an interval.
 * `status` is null until the first answer; `error` is set when the status itself could not be read.
 */
export default function useEtlSyncStatus({ refreshMs = 60000 } = {}) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);

  const reload = useCallback(async () => {
    try {
      const data = await getEtlSyncStatus();
      setStatus(data || null);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    reload();
    if (!refreshMs) return undefined;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [reload, refreshMs]);

  return { status, error, reload };
}
