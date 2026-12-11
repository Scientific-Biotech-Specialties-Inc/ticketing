export function parseNotificationData(notification) {
  if (!notification?.data) return {};
  if (typeof notification.data === 'object') return notification.data;
  try {
    return JSON.parse(notification.data);
  } catch {
    return {};
  }
}

export function isUnreadMessageNotification(notification) {
  if (!notification || notification.is_read || notification.unread === false) {
    return false;
  }
  const parsed = parseNotificationData(notification);
  const type = String(parsed.type || notification.type || '').toLowerCase();
  return (
    type === 'new_message' ||
    /new\s+message/i.test(notification.title || '') ||
    /sent\s+a\s+(new\s+)?message/i.test(notification.message || '') ||
    (typeof parsed.link === 'string' && parsed.link.includes('messages'))
  );
}

export function extractMessageNotificationTicketId(notification) {
  const parsed = parseNotificationData(notification);
  const raw = notification?.ticket_id ?? parsed.ticket_id ?? null;
  if (raw !== null && raw !== undefined && raw !== '') {
    const num = Number(String(raw).replace(/\D/g, ''));
    if (Number.isFinite(num) && num > 0) return num;
  }
  if (typeof parsed.link === 'string' && parsed.link) {
    const match = parsed.link.match(/(?:ticketId=|\/tickets\/)(\d+)/i);
    if (match?.[1]) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  const textMatch = `${notification?.title || ''} ${notification?.message || ''}`.match(
    /(?:ticket\s*#?\s*|#)(\d+)/i
  );
  if (textMatch?.[1]) {
    const num = Number(textMatch[1]);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

export function groupUnreadMessageNotifications(notifications = []) {
  const byTicketId = new Map();
  let totalUnread = 0;
  let unmatchedCount = 0;

  for (const n of notifications) {
    if (!isUnreadMessageNotification(n)) continue;
    totalUnread += 1;
    const ticketId = extractMessageNotificationTicketId(n);
    if (ticketId) {
      const existing = byTicketId.get(ticketId) || [];
      if (n.id !== undefined && n.id !== null) {
        existing.push(n.id);
      }
      byTicketId.set(ticketId, existing);
    } else {
      unmatchedCount += 1;
    }
  }

  return { totalUnread, byTicketId, unmatchedCount };
}

export function computeCombinedUnreadCount(byTicketId, echoByTicketId, unmatchedCount = 0) {
  const ticketIds = new Set([
    ...(byTicketId ? byTicketId.keys() : []),
    ...(echoByTicketId ? echoByTicketId.keys() : []),
  ]);
  let total = Math.max(0, Number(unmatchedCount || 0));
  for (const id of ticketIds) {
    const notifCount = byTicketId?.get(id)?.length || 0;
    const echoCount = echoByTicketId?.get(id) || 0;
    total += Math.max(notifCount, echoCount);
  }
  return total;
}

export function setEchoUnreadFloor(count) {
  if (typeof window !== 'undefined') {
    window.__unreadEchoCount = Math.max(0, Number(count || 0));
  }
}

export function dispatchUnreadMessageCount(count) {
  const floor = typeof window !== 'undefined' ? Number(window.__unreadEchoCount || 0) : 0;
  const safeCount = Math.max(0, Number(count || 0), floor);
  if (typeof window !== 'undefined') {
    window.__unreadMessageCount = safeCount;
    window.dispatchEvent(new CustomEvent('messages:unread', { detail: { count: safeCount } }));
  }
}

let sharedAudioCtx = null;
let lastDingTimestamp = 0;

/**
 * Plays a gentle Messenger-style "ting" chime using the Web Audio API.
 * Safe in headless/test environments and silently no-ops if autoplay is blocked.
 */
export function playMessageDing() {
  if (typeof window === 'undefined') return;
  const nowMs = Date.now();
  if (nowMs - lastDingTimestamp < 1200) return;

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;

  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended' && typeof sharedAudioCtx.resume === 'function') {
      sharedAudioCtx.resume().catch(() => {});
    }

    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, now); // C6
    osc.frequency.setValueAtTime(1318.5, now + 0.06); // E6

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.09, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);

    osc.start(now);
    osc.stop(now + 0.3);
    lastDingTimestamp = nowMs;
  } catch {
    // Ignore audio context errors (e.g., browser autoplay policy before user gesture).
  }
}
