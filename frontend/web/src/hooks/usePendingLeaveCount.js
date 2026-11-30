import { useEffect, useState } from 'react';
import { getLeaveRequestsForApproval, LEAVE_REQUESTS_CHANGED } from '@/services/ticketService';

const REFRESH_MS = 60000;

/**
 * Pending leave requests waiting on the current manager, branch admin, or superadmin.
 */
export default function usePendingLeaveCount() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (typeof getLeaveRequestsForApproval !== 'function') return undefined;
    let cancelled = false;
    const load = () => {
      Promise.resolve(getLeaveRequestsForApproval('pending'))
        .then((data) => {
          if (!cancelled) setCount(Number(data?.pending_count) || 0);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener(LEAVE_REQUESTS_CHANGED, load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(LEAVE_REQUESTS_CHANGED, load);
    };
  }, []);

  return count;
}
