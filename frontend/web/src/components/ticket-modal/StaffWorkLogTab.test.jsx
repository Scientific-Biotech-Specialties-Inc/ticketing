import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import StaffWorkLogTab from './StaffWorkLogTab';

describe('StaffWorkLogTab', () => {
  it('lists work logs newest first with the technician, hours and total', () => {
    render(
      <StaffWorkLogTab
        worklogs={[
          { id: 1, employee_id: 7, employee_name: 'Ana Reyes', task_description: 'Replaced the fuse', hours_spent: '1.50', log_date: '2026-12-09', status: 'approved' },
          { id: 2, employee_id: 8, employee_name: 'Ben Cruz', task_description: 'Calibrated the sensor', hours_spent: '2.00', log_date: '2026-12-11', status: 'pending' },
        ]}
      />,
    );

    const entries = screen.getAllByTestId('worklog-entry');
    expect(entries).toHaveLength(2);
    expect(within(entries[0]).getByText('Ben Cruz')).toBeInTheDocument();
    expect(within(entries[0]).getByText('Calibrated the sensor')).toBeInTheDocument();
    expect(within(entries[0]).getByText('Pending')).toBeInTheDocument();
    expect(within(entries[0]).getByText('Dec 11, 2026')).toBeInTheDocument();
    expect(within(entries[1]).getByText('Ana Reyes')).toBeInTheDocument();
    expect(within(entries[1]).getByText('1.5 hrs')).toBeInTheDocument();
    expect(screen.getByText('3.5 hrs total')).toBeInTheDocument();
  });

  it('falls back to the employee id when the name is missing', () => {
    render(<StaffWorkLogTab worklogs={[{ id: 1, employee_id: 42, employee_name: ' ', task_description: 'Site visit', hours_spent: 1, log_date: '2026-12-10' }]} />);
    expect(screen.getByText('Employee #42')).toBeInTheDocument();
    expect(screen.getByText('1 hr')).toBeInTheDocument();
  });

  it('shows an empty state when nothing is logged', () => {
    render(<StaffWorkLogTab worklogs={[]} />);
    expect(screen.getByText(/No work logged on this ticket yet/)).toBeInTheDocument();
  });

  it('shows a skeleton while details are still loading', () => {
    render(<StaffWorkLogTab worklogs={[]} isLoading />);
    expect(screen.getByTestId('worklog-skeleton')).toBeInTheDocument();
    expect(screen.queryByText(/No work logged/)).not.toBeInTheDocument();
  });
});
