const STORAGE_KEY = 'priority_color_map_v1';

export const SOLID_PRIORITY_COLOR_OPTIONS = [
  { value: '#DC2626', label: 'Crimson Red' },
  { value: '#EA580C', label: 'Vivid Orange' },
  { value: '#D97706', label: 'Amber Gold' },
  { value: '#16A34A', label: 'Emerald Green' },
  { value: '#2563EB', label: 'Royal Blue' },
  { value: '#252578', label: 'Deep Indigo' },
  { value: '#9333EA', label: 'Vivid Purple' },
  { value: '#DB2777', label: 'Magenta Pink' },
  { value: '#334155', label: 'Charcoal Slate' },
  { value: '#7C2D12', label: 'Dark Maroon' },
];

export const PASTEL_PRIORITY_COLOR_OPTIONS = [
  { value: 'bg-red-100 text-red-700', label: 'Soft Red', previewHex: '#FEE2E2' },
  { value: 'bg-orange-100 text-orange-700', label: 'Soft Orange', previewHex: '#FFEDD5' },
  { value: 'bg-yellow-100 text-yellow-700', label: 'Soft Yellow', previewHex: '#FEF9C3' },
  { value: 'bg-green-100 text-green-700', label: 'Soft Green', previewHex: '#DCFCE7' },
  { value: 'bg-blue-100 text-blue-700', label: 'Soft Blue', previewHex: '#DBEAFE' },
  { value: 'bg-purple-100 text-purple-700', label: 'Soft Purple', previewHex: '#F3E8FF' },
  { value: 'bg-indigo-100 text-indigo-700', label: 'Soft Indigo', previewHex: '#E0E7FF' },
  { value: 'bg-pink-100 text-pink-700', label: 'Soft Pink', previewHex: '#FCE7F3' },
  { value: 'bg-gray-100 text-gray-700', label: 'Soft Gray', previewHex: '#F3F4F6' },
];

const DEFAULT_PRIORITY_CLASSES = {
  critical: 'bg-red-100 text-red-700 border-red-200',
  high: 'bg-orange-100 text-orange-700 border-orange-200',
  medium: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  low: 'bg-green-100 text-green-700 border-green-200',
};

const FALLBACK_CLASS = 'bg-slate-100 text-slate-700 border-slate-300';

const NAMED_COLORS = {
  red: '#DC2626',
  orange: '#EA580C',
  amber: '#D97706',
  yellow: '#EAB308',
  green: '#16A34A',
  emerald: '#059669',
  blue: '#2563EB',
  indigo: '#4F46E5',
  purple: '#9333EA',
  pink: '#DB2777',
  gray: '#475569',
  slate: '#475569',
};

const TAILWIND_PREVIEW_HEX = {
  'bg-red-100 text-red-700': '#EF4444',
  'bg-orange-100 text-orange-700': '#F97316',
  'bg-yellow-100 text-yellow-700': '#EAB308',
  'bg-green-100 text-green-700': '#22C55E',
  'bg-blue-100 text-blue-700': '#3B82F6',
  'bg-purple-100 text-purple-700': '#A855F7',
  'bg-indigo-100 text-indigo-700': '#6366F1',
  'bg-pink-100 text-pink-700': '#EC4899',
  'bg-gray-100 text-gray-700': '#6B7280',
};

const loadStoredMap = () => {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

let priorityColorMap = loadStoredMap();

const persistMap = () => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(priorityColorMap));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
};

/**
 * Normalize a hex color string to #RRGGBB, or return null if invalid.
 */
export function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const shortMatch = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullMatch = trimmed.match(/^#([0-9a-fA-F]{6})$/);
  if (fullMatch) {
    return `#${fullMatch[1].toUpperCase()}`;
  }
  return null;
}

/**
 * Compute readable foreground text and border colors for a #RRGGBB background.
 */
function hexContrastColors(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);

  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

  if (luminance > 0.45) {
    return {
      color: '#1E293B',
      borderColor: 'rgba(15, 23, 42, 0.16)',
    };
  }
  return {
    color: '#FFFFFF',
    borderColor: 'rgba(0, 0, 0, 0.12)',
  };
}

/**
 * Extract a displayable hex value for <input type="color"> from any priority color value.
 */
export function toColorInputHex(color) {
  const hex = normalizeHexColor(color);
  if (hex) return hex;
  if (typeof color === 'string') {
    const trimmed = color.trim();
    if (TAILWIND_PREVIEW_HEX[trimmed]) return TAILWIND_PREVIEW_HEX[trimmed];
    const named = NAMED_COLORS[trimmed.toLowerCase()];
    if (named) return named;
  }
  return '#DC2626';
}

/**
 * Update the client-side priority color registry from an array of priority records.
 */
export function syncPriorityColorMap(priorities = [], { replace = false } = {}) {
  if (!Array.isArray(priorities)) return;
  const next = replace ? {} : { ...priorityColorMap };
  let changed = replace;

  for (const item of priorities) {
    if (!item || typeof item !== 'object') continue;
    const rawName = item.priority_name ?? item.name ?? item.label;
    const rawColor = item.color_code ?? item.color ?? item.priority_color;
    if (!rawName || !rawColor) continue;
    const key = String(rawName).trim().toLowerCase();
    const val = String(rawColor).trim();
    if (!key || !val) continue;
    if (next[key] !== val) {
      next[key] = val;
      changed = true;
    }
  }

  if (changed) {
    priorityColorMap = next;
    persistMap();
  }
}

/**
 * Clear the in-memory and stored priority color registry (useful in tests).
 */
export function resetPriorityColorMap() {
  priorityColorMap = {};
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * Resolve the raw configured color string for a priority name, if known.
 */
export function getConfiguredPriorityColor(priorityName, explicitColor = null) {
  if (explicitColor && String(explicitColor).trim()) {
    return String(explicitColor).trim();
  }
  if (!priorityName) return null;
  const key = String(priorityName).trim().toLowerCase();
  return priorityColorMap[key] || null;
}

/**
 * Build className and inline style props to render any priority badge consistently,
 * supporting custom hex colors (solid or pastel), Tailwind utility classes, and fallbacks.
 */
export function getPriorityBadgeProps(priorityName, explicitColor = null) {
  const configured = getConfiguredPriorityColor(priorityName, explicitColor);

  if (configured) {
    const hex = normalizeHexColor(configured);
    if (hex) {
      const { color, borderColor } = hexContrastColors(hex);
      return {
        className: 'border',
        style: {
          backgroundColor: hex,
          color,
          borderColor,
        },
      };
    }

    const namedHex = NAMED_COLORS[configured.toLowerCase()];
    if (namedHex) {
      const { color, borderColor } = hexContrastColors(namedHex);
      return {
        className: 'border',
        style: {
          backgroundColor: namedHex,
          color,
          borderColor,
        },
      };
    }

    // Tailwind class string (e.g. "bg-red-100 text-red-700" or "bg-red-600 text-white").
    const hasBorder = /\bborder\b/.test(configured);
    return {
      className: hasBorder ? configured : `${configured} border border-current/15`,
      style: undefined,
    };
  }

  const key = String(priorityName || '').trim().toLowerCase();
  return {
    className: `${DEFAULT_PRIORITY_CLASSES[key] || FALLBACK_CLASS} border`,
    style: undefined,
  };
}
