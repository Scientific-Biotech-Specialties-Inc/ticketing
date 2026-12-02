import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ContractInfoCard, { ExpiredAtOpenBadge } from './ContractInfoCard';
import { daysLeftText } from '@/utils/contractStatus';
import { chatSenderLabel } from '@/utils/chatSender';

const staffContract = {
  code: 'CTR-2041', status: 'expiring', start_date: '2026-01-01', end_date: '2026-12-10',
  days_left: 11, branch_name: 'SBSI Makati Branch', status_at_open: 'active',
};

describe('ContractInfoCard', () => {
  it.each([
    ['active', 'Active'], ['expiring', 'Expiring'], ['expired', 'Expired'], ['upcoming', 'Upcoming'], ['none', 'No Contract'],
  ])('shows the %s status as a Title Case badge', (status, label) => {
    render(<ContractInfoCard contract={{ ...staffContract, status }} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('shows the full contract to staff, with the status at ticket open when it differs', () => {
    render(<ContractInfoCard contract={staffContract} variant="staff" />);
    expect(screen.getByText('CTR-2041')).toBeInTheDocument();
    expect(screen.getByText('Jan 1, 2026')).toBeInTheDocument();
    expect(screen.getByText('Dec 10, 2026')).toBeInTheDocument();
    expect(screen.getByText('11 days left')).toBeInTheDocument();
    expect(screen.getByText('SBSI Makati Branch')).toBeInTheDocument();
    expect(screen.getByText('At ticket open: Active')).toBeInTheDocument();
  });

  it('hides the at open line when the status did not change', () => {
    render(<ContractInfoCard contract={{ ...staffContract, status_at_open: 'expiring' }} />);
    expect(screen.queryByText(/At ticket open/)).not.toBeInTheDocument();
  });

  it('shows customers only the status and end date', () => {
    render(<ContractInfoCard contract={{ status: 'active', end_date: '2027-03-31' }} variant="customer" />);
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Mar 31, 2027')).toBeInTheDocument();
    expect(screen.queryByText('Contract Code')).not.toBeInTheDocument();
    expect(screen.queryByText('Days Left')).not.toBeInTheDocument();
  });

  it('renders nothing for a ticket with no item', () => {
    const { container } = render(<ContractInfoCard contract={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('flags tickets opened on an expired contract', () => {
    const { rerender } = render(<ExpiredAtOpenBadge ticket={{ contract_status_at_open: 'expired' }} />);
    expect(screen.getByText('Expired Contract')).toBeInTheDocument();
    rerender(<ExpiredAtOpenBadge ticket={{ contract_status_at_open: 'active' }} />);
    expect(screen.queryByText('Expired Contract')).not.toBeInTheDocument();
  });

  it('words days left and ended contracts', () => {
    expect(daysLeftText(1)).toBe('1 day left');
    expect(daysLeftText(0)).toBe('Ends today');
    expect(daysLeftText(-3)).toBe('Ended 3 days ago');
  });
});

describe('chatSenderLabel', () => {
  it('names the posting email for customer messages and keeps older messages as they were', () => {
    expect(chatSenderLabel({ sender_type: 'customer', sender_name: "St. Luke's", sender_email: 'nurse1@stlukes.ph' }))
      .toBe("St. Luke's (nurse1@stlukes.ph)");
    expect(chatSenderLabel({ sender_type: 'customer', sender_name: "St. Luke's" })).toBe("St. Luke's");
    expect(chatSenderLabel({ sender_type: 'cs', sender_name: 'Ana', sender_email: 'x@y.z' })).toBe('Ana');
  });
});
