import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PredictiveAnalyticsSettingsPanel from './PredictiveAnalyticsSettingsPanel';
import * as configurationService from '@/services/configurationService';

vi.mock('@/services/configurationService', () => ({
  getPredictiveAnalyticsConfig: vi.fn(),
  updatePredictiveAnalyticsConfig: vi.fn(),
  resetPredictiveAnalyticsConfig: vi.fn(),
}));

describe('PredictiveAnalyticsSettingsPanel', () => {
  const onSuccess = vi.fn();
  const onError = vi.fn();
  const onConfirm = vi.fn();
  const onCloseConfirm = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    configurationService.getPredictiveAnalyticsConfig.mockResolvedValue({ enabled: true });
    configurationService.updatePredictiveAnalyticsConfig.mockImplementation(async (enabled) => ({ enabled }));
    configurationService.resetPredictiveAnalyticsConfig.mockResolvedValue({ enabled: true });
  });

  it('loads the saved state and confirms before disabling predictive analytics', async () => {
    render(
      <PredictiveAnalyticsSettingsPanel
        onSuccess={onSuccess}
        onError={onError}
        onConfirm={onConfirm}
        onCloseConfirm={onCloseConfirm}
      />
    );

    const disableBtn = await screen.findByRole('button', { name: /Disabled/i });
    await waitFor(() => expect(disableBtn).not.toBeDisabled());

    fireEvent.click(disableBtn);

    expect(onConfirm).toHaveBeenCalledWith(
      'Disable Predictive Analytics?',
      expect.stringContaining('hide the Predictive Analytics tab'),
      expect.any(Function),
      expect.objectContaining({ confirmText: 'Disable Predictive Analytics' })
    );
    expect(configurationService.updatePredictiveAnalyticsConfig).not.toHaveBeenCalled();

    const confirmCallback = onConfirm.mock.calls[0][2];
    confirmCallback();

    await waitFor(() => {
      expect(configurationService.updatePredictiveAnalyticsConfig).toHaveBeenCalledWith(false);
    });
    expect(onCloseConfirm).toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith('Predictive Analytics Disabled', expect.any(String));
  });

  it('allows re-enabling and restoring default from the disabled state', async () => {
    configurationService.getPredictiveAnalyticsConfig.mockResolvedValue({ enabled: false });

    render(
      <PredictiveAnalyticsSettingsPanel
        onSuccess={onSuccess}
        onError={onError}
        onConfirm={onConfirm}
        onCloseConfirm={onCloseConfirm}
      />
    );

    const restoreBtn = await screen.findByRole('button', { name: /Restore Default \(Enabled\)/i });
    await waitFor(() => expect(restoreBtn).not.toBeDisabled());

    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(configurationService.resetPredictiveAnalyticsConfig).toHaveBeenCalled();
    });
    expect(onSuccess).toHaveBeenCalledWith('Predictive Analytics Restored', expect.any(String));

    const enableBtn = screen.getByRole('button', { name: /Enabled.*Full Insights/is });
    expect(enableBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('re-enables directly without confirmation when clicking Enabled from disabled state', async () => {
    configurationService.getPredictiveAnalyticsConfig.mockResolvedValue({ enabled: false });

    render(
      <PredictiveAnalyticsSettingsPanel
        onSuccess={onSuccess}
        onError={onError}
        onConfirm={onConfirm}
        onCloseConfirm={onCloseConfirm}
      />
    );

    const enableBtn = await screen.findByRole('button', { name: /Enabled.*Full Insights/is });
    await waitFor(() => expect(enableBtn).not.toBeDisabled());

    fireEvent.click(enableBtn);
    await waitFor(() => {
      expect(configurationService.updatePredictiveAnalyticsConfig).toHaveBeenCalledWith(true);
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith('Predictive Analytics Enabled', expect.any(String));
  });
});
