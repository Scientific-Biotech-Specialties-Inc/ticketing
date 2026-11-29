import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ContractsTab from './ContractsTab';

vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

vi.mock('@/services/organizationDetailCache', () => ({
  peekOrganizationSection: () => null,
}));

const CONTRACTS = [
  { id: 1, contract_code: 'CT-MKT', branch_id: 'sbsi-makati', branch_name: 'SBSI Makati', source: 'manual', status: 'active', items: [] },
  { id: 2, contract_code: 'CT-CEB', branch_id: 'sbsi-cebu', branch_name: 'SBSI Cebu', source: 'manual', status: 'active', items: [] },
  { id: 3, contract_code: 'CT-NONE', branch_id: null, source: 'manual', status: 'active', items: [] },
];

vi.mock('@/services/superadminCustomerService', () => ({
  getOrganizationContracts: vi.fn(() => Promise.resolve(CONTRACTS)),
  getOrganizationEquipment: vi.fn(() => Promise.resolve([])),
  createContract: vi.fn(),
  updateContract: vi.fn(),
  deleteContract: vi.fn(),
  setContractItems: vi.fn(),
}));

const BRANCHES = [
  { slug: 'sbsi-makati', name: 'SBSI Makati', is_active: true },
  { slug: 'sbsi-cebu', name: 'SBSI Cebu', is_active: true },
  { slug: 'sbsi-davao', name: 'SBSI Davao', is_active: true },
  { slug: 'old-branch', name: 'Old Branch', is_active: false },
];

describe('ContractsTab branch filter', () => {
  beforeEach(() => vi.clearAllMocks());

  const filter = () => screen.getByLabelText('Filter contracts by branch');

  it('defaults to All branches and lists active branches plus No branch', async () => {
    render(<ContractsTab organizationId={7} branches={BRANCHES} />);
    await screen.findByTestId('contract-CT-MKT');

    expect(filter().value).toBe('all');
    const options = Array.from(filter().querySelectorAll('option')).map((o) => o.textContent);
    expect(options).toEqual(['All branches', 'SBSI Makati', 'SBSI Cebu', 'SBSI Davao', 'No branch']);
    expect(screen.getAllByTestId(/^contract-/)).toHaveLength(3);
  });

  it('shows only the selected branch, and No branch shows contracts without a branch', async () => {
    render(<ContractsTab organizationId={7} branches={BRANCHES} />);
    await screen.findByTestId('contract-CT-MKT');

    fireEvent.change(filter(), { target: { value: 'sbsi-cebu' } });
    expect(screen.getAllByTestId(/^contract-/).map((el) => el.dataset.testid)).toEqual(['contract-CT-CEB']);

    fireEvent.change(filter(), { target: { value: 'none' } });
    expect(screen.getAllByTestId(/^contract-/).map((el) => el.dataset.testid)).toEqual(['contract-CT-NONE']);
  });

  it('shows the empty state for a branch with no contracts', async () => {
    render(<ContractsTab organizationId={7} branches={BRANCHES} />);
    await screen.findByTestId('contract-CT-MKT');

    fireEvent.change(filter(), { target: { value: 'sbsi-davao' } });
    expect(screen.getByText('No contracts for this branch.')).toBeInTheDocument();
  });
});
