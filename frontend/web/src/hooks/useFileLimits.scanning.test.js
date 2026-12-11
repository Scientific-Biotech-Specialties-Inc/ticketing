import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('@/services/configurationService', () => ({
  getFileLimitsConfig: vi.fn(),
}));

import * as configurationService from '@/services/configurationService';
import useFileLimits from './useFileLimits';

describe('useFileLimits: malware scanning flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('assumes scanning is on until the configuration loads', () => {
    configurationService.getFileLimitsConfig.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useFileLimits());

    expect(result.current.malwareScanningEnabled).toBe(true);
  });

  it('reports scanning off when the superadmin turned it off', async () => {
    configurationService.getFileLimitsConfig.mockResolvedValue({ maxFileSizeMB: 15, maxFileCount: 5, malwareScanningEnabled: false });

    const { result } = renderHook(() => useFileLimits());

    await waitFor(() => expect(result.current.malwareScanningEnabled).toBe(false));
  });

  it('keeps scanning on when the configuration does not mention it', async () => {
    configurationService.getFileLimitsConfig.mockResolvedValue({ maxFileSizeMB: 10, maxFileCount: 3 });

    const { result } = renderHook(() => useFileLimits());

    await waitFor(() => expect(result.current.maxFileSizeMB).toBe(10));
    expect(result.current.malwareScanningEnabled).toBe(true);
  });

  it('keeps scanning on when the configuration cannot be loaded', async () => {
    configurationService.getFileLimitsConfig.mockRejectedValue(new Error('down'));

    const { result } = renderHook(() => useFileLimits());

    await waitFor(() => expect(configurationService.getFileLimitsConfig).toHaveBeenCalled());
    expect(result.current.malwareScanningEnabled).toBe(true);
  });
});
