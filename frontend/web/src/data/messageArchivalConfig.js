/**
 * Message thread archival on ticket closure.
 *
 * The setting is persisted server-side as `archiveOnClosureEnabled` inside the
 * ticket lifecycle windows configuration (configuration-service), and messaging-service
 * enforces it when posting, editing or joining a Closed ticket's thread. This module
 * mirrors the last known value from the cached windows configuration so views can
 * render synchronously, and dispatches a change event so open pages react at once.
 */
import { TS100_WINDOW_CONFIG_CACHE_KEY } from '@/services/configurationService';

export const MESSAGE_ARCHIVAL_STORAGE_KEY = 'superadmin_archive_message_thread_on_closure';

export const DEFAULT_MESSAGE_ARCHIVAL_ENABLED = true;

/**
 * Check if message thread archival on ticket closure is enabled.
 * Reads the cached server windows configuration first, then the local mirror.
 * Default: true (ON).
 * @returns {boolean}
 */
export function isMessageArchivalOnClosureEnabled() {
  try {
    const cached = JSON.parse(localStorage.getItem(TS100_WINDOW_CONFIG_CACHE_KEY) || 'null');
    if (cached && typeof cached.archiveOnClosureEnabled !== 'undefined') {
      return Boolean(cached.archiveOnClosureEnabled);
    }
    const val = localStorage.getItem(MESSAGE_ARCHIVAL_STORAGE_KEY);
    if (val === null) return DEFAULT_MESSAGE_ARCHIVAL_ENABLED;
    return Boolean(JSON.parse(val));
  } catch {
    return DEFAULT_MESSAGE_ARCHIVAL_ENABLED;
  }
}

/**
 * Update the local mirror of the archival toggle and notify open views.
 * Persisting to the server is done through updateWindowConfiguration().
 * @param {boolean} enabled
 */
export function setMessageArchivalOnClosureEnabled(enabled) {
  try {
    const value = Boolean(enabled);
    localStorage.setItem(MESSAGE_ARCHIVAL_STORAGE_KEY, JSON.stringify(value));
    window.dispatchEvent(new CustomEvent('message_archival_toggle_changed', { detail: { enabled: value } }));
  } catch (err) {
    console.error('Failed to save message thread archival toggle to localStorage:', err);
  }
}
