import { describe, it, expect, beforeEach } from 'vitest';
import {
  getPriorityBadgeProps,
  normalizeHexColor,
  resetPriorityColorMap,
  syncPriorityColorMap,
  toColorInputHex,
} from './priorityColor';

describe('priorityColor utilities', () => {
  beforeEach(() => {
    resetPriorityColorMap();
  });

  it('renders dark/bold hex colors with white text and light hex colors with dark text', () => {
    const solid = getPriorityBadgeProps('Critical', '#DC2626');
    expect(solid.style).toEqual({
      backgroundColor: '#DC2626',
      color: '#FFFFFF',
      borderColor: 'rgba(0, 0, 0, 0.12)',
    });

    const light = getPriorityBadgeProps('Low', '#FEF08A');
    expect(light.style).toEqual({
      backgroundColor: '#FEF08A',
      color: '#1E293B',
      borderColor: 'rgba(15, 23, 42, 0.16)',
    });
  });

  it('supports Tailwind class strings and falls back cleanly by priority name', () => {
    const pastel = getPriorityBadgeProps('Medium', 'bg-yellow-100 text-yellow-700');
    expect(pastel.style).toBeUndefined();
    expect(pastel.className).toContain('bg-yellow-100 text-yellow-700');

    const fallback = getPriorityBadgeProps('High');
    expect(fallback.style).toBeUndefined();
    expect(fallback.className).toContain('bg-orange-100');
  });

  it('syncs configured priority colors and resolves them when ticket rows omit explicit color', () => {
    syncPriorityColorMap([
      { priority_ID: 4, priority_name: 'Critical', color_code: '#252578' },
      { priority_ID: 1, priority_name: 'Low', color_code: '#16A34A' },
    ]);

    const resolved = getPriorityBadgeProps('Critical');
    expect(resolved.style?.backgroundColor).toBe('#252578');
    expect(resolved.style?.color).toBe('#FFFFFF');

    // Explicit ticket color still takes precedence over stored map.
    const overridden = getPriorityBadgeProps('Critical', '#7C2D12');
    expect(overridden.style?.backgroundColor).toBe('#7C2D12');
  });

  it('normalizes 3-digit hex codes and maps Tailwind presets for color inputs', () => {
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(normalizeHexColor('invalid')).toBeNull();
    expect(toColorInputHex('bg-blue-100 text-blue-700')).toBe('#3B82F6');
    expect(toColorInputHex('#0f172a')).toBe('#0F172A');
  });
});
