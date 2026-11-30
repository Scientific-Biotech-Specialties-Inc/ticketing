import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EscalationStepUpPanel, { BranchEscalationOverride, toPayload, toForm, formatDuration } from './EscalationStepUpPanel';
import {
  saveEscalationStepUpConfig,
  getEscalationStepUpConfig,
  resetEscalationStepUpConfig,
} from '@/services/configurationService';

const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));
vi.mock('@/services/ticketService', () => ({
  getPrioritySlas: vi.fn(async () => ({ priorities: [{ id: 3, name: 'High' }, { id: 4, name: 'Critical' }] })),
  getBranches: vi.fn(async () => [{ id: 1, name: 'Main' }, { id: 2, name: 'North' }]),
}));
vi.mock('@/services/configurationService', () => ({
  getEscalationStepUpConfig: vi.fn(),
  saveEscalationStepUpConfig: vi.fn(),
  resetEscalationStepUpConfig: vi.fn(),
}));

const CONFIG = {
  enabled: true,
  reminder_percent: 75,
  priorities: { 3: { minutes: 240, clock: 'wall' }, 4: { minutes: 60, clock: 'wall' }, 9: { minutes: 30, clock: 'wall' } },
  fallback: { minutes: 480, clock: 'business' },
  branches: [],
};

describe('EscalationStepUpPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEscalationStepUpConfig.mockResolvedValue(CONFIG);
    saveEscalationStepUpConfig.mockImplementation(async (value) => value);
  });

  it('renders the saved windows in natural units for every current priority', async () => {
    render(<EscalationStepUpPanel />);
    expect(screen.getByTestId('escalation-step-up-skeleton')).toBeInTheDocument();

    expect(await screen.findByLabelText('High')).toHaveValue('4');
    expect(screen.getByLabelText('High unit')).toHaveValue('hours');
    expect(screen.getByLabelText('Critical')).toHaveValue('1');
    expect(screen.getByLabelText('Critical unit')).toHaveValue('hours');
    expect(screen.getByLabelText('Any other priority')).toHaveValue('8');
    expect(screen.getByLabelText('Any other priority unit')).toHaveValue('hours');
    expect(screen.getByLabelText('Reminder point')).toHaveValue('75');
  });

  it('keeps Save Changes disabled until something changes', async () => {
    render(<EscalationStepUpPanel />);
    await screen.findByLabelText('High');
    expect(screen.getByRole('button', { name: /Save Changes/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('High'), { target: { value: '5' } });
    expect(screen.getByRole('button', { name: /Save Changes/ })).toBeEnabled();
  });

  it('lists branch overrides and links to the branch tab to edit them', async () => {
    getEscalationStepUpConfig.mockResolvedValue({
      ...CONFIG,
      branches: { 2: { enabled: false, priorities: { 3: { minutes: 120, clock: 'wall' } } } },
    });
    const onManage = vi.fn();
    render(<EscalationStepUpPanel onManageBranchOverrides={onManage} />);
    const summary = await screen.findByTestId('escalation-branch-overrides-summary');

    expect(summary).toHaveTextContent('North');
    expect(summary).toHaveTextContent('1 custom window');
    expect(summary).toHaveTextContent('Paused');
    expect(screen.queryByLabelText('Branch to override')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onManage).toHaveBeenCalledWith('2');
  });

  it('blocks a save with out of range values', async () => {
    render(<EscalationStepUpPanel />);
    const high = await screen.findByLabelText('High');
    fireEvent.change(screen.getByLabelText('High unit'), { target: { value: 'mins' } });
    fireEvent.change(high, { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Reminder point'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    expect(await screen.findByText('Use a whole number from 50 to 95.')).toBeInTheDocument();
    expect(screen.getAllByText(/Use 15 to 10080 minutes/).length).toBeGreaterThan(0);
    expect(saveEscalationStepUpConfig).not.toHaveBeenCalled();
  });

  it('supports unit switching, reminder presets, live reminder previews, and clock toggles', async () => {
    render(<EscalationStepUpPanel />);
    const high = await screen.findByLabelText('High');

    expect(screen.getByText('After 3 hrs')).toBeInTheDocument();
    expect(screen.getByText('1 hr before step-up')).toBeInTheDocument();
    expect(screen.getByText('After 45 mins')).toBeInTheDocument();

    // Switch High to 1 day via value + unit selector.
    fireEvent.change(high, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('High unit'), { target: { value: 'days' } });
    expect(screen.getByText('After 18 hrs')).toBeInTheDocument();
    expect(screen.getByText('6 hrs before step-up')).toBeInTheDocument();

    // Quick reminder preset updates Reminder point and live example.
    fireEvent.click(screen.getByRole('button', { name: '80%' }));
    expect(screen.getByLabelText('Reminder point')).toHaveValue('80');

    // Switch High clock to Business hrs via segmented toggle.
    const highClockGroup = screen.getByRole('group', { name: 'High clock' });
    fireEvent.click(highClockGroup.querySelector('button[title="Business hours"]'));

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(saveEscalationStepUpConfig).toHaveBeenCalled());
    expect(saveEscalationStepUpConfig.mock.calls[0][0].reminder_percent).toBe(80);
    expect(saveEscalationStepUpConfig.mock.calls[0][0].priorities[3]).toEqual({
      minutes: 1440,
      clock: 'business',
    });
  });

  it('tracks unsaved changes, discards edits, and confirms reset to defaults', async () => {
    resetEscalationStepUpConfig.mockResolvedValue({ ...CONFIG, reminder_percent: 80 });
    render(<EscalationStepUpPanel />);
    const high = await screen.findByLabelText('High');

    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    fireEvent.change(high, { target: { value: '5' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Discard/ }));
    expect(high).toHaveValue('4');
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

    // Reset requires confirmation modal.
    fireEvent.click(screen.getByRole('button', { name: /Reset to Defaults/ }));
    expect(await screen.findByText('Reset Escalation Settings?')).toBeInTheDocument();
    expect(resetEscalationStepUpConfig).not.toHaveBeenCalled();

    const confirmButtons = screen.getAllByRole('button', { name: 'Reset to Defaults' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(resetEscalationStepUpConfig).toHaveBeenCalledTimes(1));
    expect(await screen.findByLabelText('Reminder point')).toHaveValue('80');
  });

  it('shows a paused banner and disables controls when Automatic Step Up is switched off', async () => {
    render(<EscalationStepUpPanel />);
    const high = await screen.findByLabelText('High');

    fireEvent.click(screen.getByRole('switch', { name: 'Automatic step up enabled' }));
    expect(screen.getByText('Automatic step-up is paused')).toBeInTheDocument();
    expect(high).toBeDisabled();
    expect(screen.getByLabelText('Reminder point')).toBeDisabled();
  });

  it('displays business hours context and links to edit business hours', async () => {
    const onOpenBusinessHours = vi.fn();
    render(
      <EscalationStepUpPanel
        businessHours={{ enabled: true, startTime: '08:00', endTime: '17:00', timezone: 'Asia/Manila', workingDays: [1, 2, 3, 4, 5] }}
        onOpenBusinessHours={onOpenBusinessHours}
      />
    );

    const note = await screen.findByTestId('escalation-business-hours-note');
    expect(note).toHaveTextContent('08:00–17:00 (Asia/Manila) on Mon, Tue, Wed, Thu, Fri');

    fireEvent.click(screen.getByRole('button', { name: /Edit Business Hours/ }));
    expect(onOpenBusinessHours).toHaveBeenCalledTimes(1);
  });

  it('applies a clock mode across all rows with the bulk clock buttons', async () => {
    render(<EscalationStepUpPanel />);
    await screen.findByLabelText('High');

    const bulkGroup = screen.getByText('Set all clocks:').parentElement;
    fireEvent.click(bulkGroup.querySelector('button:nth-of-type(2)'));

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(saveEscalationStepUpConfig).toHaveBeenCalled());
    expect(saveEscalationStepUpConfig.mock.calls[0][0].priorities[3].clock).toBe('business');
    expect(saveEscalationStepUpConfig.mock.calls[0][0].priorities[4].clock).toBe('business');
    expect(saveEscalationStepUpConfig.mock.calls[0][0].fallback.clock).toBe('business');
  });
});

describe('BranchEscalationOverride', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEscalationStepUpConfig.mockResolvedValue(CONFIG);
    saveEscalationStepUpConfig.mockImplementation(async (value) => value);
  });

  it('saves only current priorities and a new branch override', async () => {
    render(<BranchEscalationOverride branchId="2" branchName="North" />);

    expect(await screen.findByText(/North follows the system-wide step-up windows/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add Branch Override/ }));
    const branchHigh = await screen.findByTestId('escalation-branch-2');
    fireEvent.change(branchHigh.querySelector('#escalation-branch-2-3-minutes'), { target: { value: '120' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Escalation/ }));
    await waitFor(() => expect(saveEscalationStepUpConfig).toHaveBeenCalled());

    const payload = saveEscalationStepUpConfig.mock.calls[0][0];
    // Priority 9 no longer exists, so it drops out on save.
    expect(Object.keys(payload.priorities).sort()).toEqual(['3', '4']);
    expect(payload.branches['2']).toEqual({ enabled: true, priorities: { 3: { minutes: 120, clock: 'wall' } } });
    expect(toast.success).toHaveBeenCalled();
  });
});

describe('toForm / toPayload / formatDuration', () => {
  it('prefills a priority with no saved entry from the fallback', () => {
    const form = toForm({ ...CONFIG, priorities: {} }, [{ id: 3, name: 'High' }]);
    expect(form.priorities[3]).toEqual({ minutes: '480', clock: 'business' });
    expect(toPayload(form, [{ id: 3, name: 'High' }]).priorities).toEqual({ 3: { minutes: 480, clock: 'business' } });
  });

  it('formats minutes into readable durations', () => {
    expect(formatDuration(45)).toBe('45 mins');
    expect(formatDuration(60)).toBe('1 hr');
    expect(formatDuration(240)).toBe('4 hrs');
    expect(formatDuration(1440)).toBe('1 day');
    expect(formatDuration(1500)).toBe('1 day 1 hr');
  });
});
