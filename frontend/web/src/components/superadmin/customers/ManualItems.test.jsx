import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));

const api = {
  getOrganizationEquipment: vi.fn(),
  updateItem: vi.fn(),
  deleteItem: vi.fn(),
};
vi.mock('@/services/superadminCustomerService', () => ({
  getOrganizationEquipment: (...a) => api.getOrganizationEquipment(...a),
  updateItem: (...a) => api.updateItem(...a),
  deleteItem: (...a) => api.deleteItem(...a),
  searchOrganizations: vi.fn().mockResolvedValue([]),
  checkCustomer: vi.fn(),
  createCustomerItem: vi.fn(),
}));

import { contractStatusFor, itemSourceLabel, localToday } from '@/utils/contractStatus';
import EquipmentTab from './EquipmentTab';
import EditItemModal from './EditItemModal';
import CreateUserModal from './CreateUserModal';

const TODAY = '2026-06-15';

function shift(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localToday(d);
}

const BRANCHES = [
  { slug: 'makati', name: 'SBSI Makati Branch', is_active: true },
  { slug: 'cebu', name: 'SBSI Cebu Branch', is_active: true },
];

const MANUAL = {
  machine_id: 10,
  item_name: 'Hematology Analyzer',
  brand: 'Sysmex XN-1000',
  type: 'service',
  serial_number: 'SN-1',
  source: 'manual',
  ticket_count: 0,
  branch_id: 'makati',
  branch_name: 'SBSI Makati Branch',
  contract_id: null,
  contract_code: null,
  contract_start_date: null,
  contract_end_date: null,
  contract_status: 'none',
  contract_shared_count: 0,
  registered_by_email: 'lab@hospital.test',
};

describe('contractStatusFor (live badge rule)', () => {
  it('follows the server order: none, expired, upcoming, expiring, active', () => {
    expect(contractStatusFor('', '', TODAY)).toBe('none');
    expect(contractStatusFor('2026-01-01', '2026-06-14', TODAY)).toBe('expired');
    expect(contractStatusFor('2026-06-16', '2027-06-16', TODAY)).toBe('upcoming');
    expect(contractStatusFor('2026-01-01', '2026-06-25', TODAY)).toBe('expiring');
    expect(contractStatusFor('2026-01-01', '2026-07-15', TODAY)).toBe('expiring');
    expect(contractStatusFor('2026-01-01', '2026-07-16', TODAY)).toBe('active');
    expect(contractStatusFor('2026-06-15', '2026-06-15', TODAY)).toBe('expiring');
  });

  it('expired wins over upcoming, like the server', () => {
    expect(contractStatusFor('2026-07-01', '2026-06-01', TODAY)).toBe('expired');
  });

  it('maps every source to a Title Case badge', () => {
    expect(['manual', 'cms', 'crms', 'seed'].map(itemSourceLabel)).toEqual(['Manual', 'CMS', 'CRMS', 'System']);
  });
});

describe('EquipmentTab source column and actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOrganizationEquipment.mockResolvedValue({
      directoryAvailable: true,
      data: [
        MANUAL,
        { ...MANUAL, machine_id: 11, item_name: 'Ventilator', source: 'manual', ticket_count: 2, serial_number: 'SN-2' },
        { ...MANUAL, machine_id: 12, item_name: 'CT Scanner', source: 'cms', serial_number: 'SN-3' },
        { ...MANUAL, machine_id: 13, item_name: 'MRI', source: 'crms', serial_number: 'SN-4' },
        { ...MANUAL, machine_id: 14, item_name: 'LIS', type: 'software', source: 'seed', serial_number: null },
      ],
    });
  });

  it('shows Title Case source badges and the managed by notes', async () => {
    render(<EquipmentTab organizationId={7} branches={BRANCHES} />);
    await screen.findByText('Hematology Analyzer');

    expect(screen.getAllByText('Manual')).toHaveLength(2);
    expect(screen.getByText('CMS')).toBeInTheDocument();
    expect(screen.getByText('CRMS')).toBeInTheDocument();
    expect(screen.getByText('System')).toBeInTheDocument();

    expect(screen.getByText('Managed by CMS')).toBeInTheDocument();
    expect(screen.getByText('Managed by CRMS')).toBeInTheDocument();
    expect(screen.getByText('System starter software')).toBeInTheDocument();
    expect(screen.queryByLabelText('Edit CT Scanner')).not.toBeInTheDocument();
  });

  it('disables Delete with the ticket count when the item has tickets', async () => {
    render(<EquipmentTab organizationId={7} branches={BRANCHES} />);
    await screen.findByText('Ventilator');

    expect(screen.getByLabelText('Delete Ventilator')).toBeDisabled();
    expect(screen.getByTitle("Has 2 tickets, can't be deleted")).toBeInTheDocument();
    expect(screen.getByLabelText('Delete Hematology Analyzer')).not.toBeDisabled();
  });

  it('deletes a manual item after confirming and tells the parent', async () => {
    const onChanged = vi.fn();
    api.deleteItem.mockResolvedValue();
    render(<EquipmentTab organizationId={7} branches={BRANCHES} onChanged={onChanged} />);
    await screen.findByText('Hematology Analyzer');

    fireEvent.click(screen.getByLabelText('Delete Hematology Analyzer'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete Hematology Analyzer?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deleteItem).toHaveBeenCalledWith(10));
    expect(onChanged).toHaveBeenCalled();
  });
});

describe('EditItemModal', () => {
  beforeEach(() => vi.clearAllMocks());

  it('locks the serial when the item has tickets', () => {
    render(<EditItemModal item={{ ...MANUAL, ticket_count: 3 }} isOpen onClose={() => {}} branches={BRANCHES} />);
    expect(screen.getByLabelText('Serial Number')).toHaveAttribute('readonly');
    expect(screen.getByText('Locked because this item has tickets')).toBeInTheDocument();
  });

  it('warns before changing dates on a contract shared with other items', () => {
    const item = { ...MANUAL, contract_id: 5, contract_code: 'MAN-10', contract_start_date: '2026-01-01', contract_end_date: '2027-01-01', contract_shared_count: 2 };
    render(<EditItemModal item={item} isOpen onClose={() => {}} branches={BRANCHES} />);

    expect(screen.queryByText(/also covers/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Contract End Date'), { target: { value: '2028-01-01' } });
    expect(screen.getByText('This contract also covers 2 other items. Their dates change too.')).toBeInTheDocument();
  });

  it('sends only the changed fields and both dates as null to clear the contract', async () => {
    const item = { ...MANUAL, contract_id: 5, contract_code: 'MAN-10', contract_start_date: '2026-01-01', contract_end_date: '2027-01-01' };
    api.updateItem.mockResolvedValue({ ...item, item_name: 'Renamed' });
    const onSaved = vi.fn();
    render(<EditItemModal item={item} isOpen onClose={() => {}} onSaved={onSaved} branches={BRANCHES} />);

    fireEvent.change(screen.getByLabelText('Equipment Name'), { target: { value: 'Renamed' } });
    fireEvent.change(screen.getByLabelText('Contract Start Date'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Contract End Date'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(api.updateItem).toHaveBeenCalledWith(10, {
      item_name: 'Renamed',
      contract_start_date: null,
      contract_end_date: null,
    }));
    expect(onSaved).toHaveBeenCalled();
  });

  it('shows a serial_taken refusal under the serial field', async () => {
    api.updateItem.mockRejectedValue({ response: { status: 409, data: { code: 'serial_taken', message: 'Serial SN-9 is already registered to another item.' } } });
    render(<EditItemModal item={MANUAL} isOpen onClose={() => {}} branches={BRANCHES} />);

    fireEvent.change(screen.getByLabelText('Serial Number'), { target: { value: 'SN-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(await screen.findByText('Serial SN-9 is already registered to another item.')).toBeInTheDocument();
  });
});

describe('CreateUserModal contract fields', () => {
  it('shows the live status as dates change and never blocks saving', () => {
    render(<CreateUserModal isOpen onClose={() => {}} branches={BRANCHES} defaultBranchSlug="makati" />);
    const badge = screen.getByTestId('create-contract-status');
    expect(badge).toHaveTextContent('No Contract');

    fireEvent.change(screen.getByLabelText('Contract Start Date'), { target: { value: shift(-400) } });
    fireEvent.change(screen.getByLabelText('Contract End Date'), { target: { value: shift(-1) } });
    expect(badge).toHaveTextContent('Expired');

    fireEvent.change(screen.getByLabelText('Contract Start Date'), { target: { value: shift(5) } });
    fireEvent.change(screen.getByLabelText('Contract End Date'), { target: { value: shift(400) } });
    expect(badge).toHaveTextContent('Upcoming');

    fireEvent.change(screen.getByLabelText('Contract Start Date'), { target: { value: shift(-10) } });
    fireEvent.change(screen.getByLabelText('Contract End Date'), { target: { value: shift(10) } });
    expect(badge).toHaveTextContent('Expiring');

    expect(screen.getByRole('button', { name: 'Create User' })).not.toBeDisabled();
  });

  it('asks for the other date when only one is filled', async () => {
    render(<CreateUserModal isOpen onClose={() => {}} branches={BRANCHES} defaultBranchSlug="makati" />);
    fireEvent.change(screen.getByLabelText('Contract Start Date'), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
    expect(await screen.findByText('Enter the contract end date too.')).toBeInTheDocument();
  });

  it('uses a single vertical scroll container so the modal never renders two scrollbars', () => {
    render(<CreateUserModal isOpen onClose={() => {}} branches={BRANCHES} defaultBranchSlug="makati" />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('overflow-hidden', 'flex', 'flex-col');
    expect(dialog).not.toHaveClass('overflow-y-auto');

    const scrollableRegions = dialog.querySelectorAll('.overflow-y-auto');
    expect(scrollableRegions).toHaveLength(1);
    expect(scrollableRegions[0]).toHaveClass('min-h-0', 'flex-auto');
  });

  it('marks required fields with a destructive asterisk and toggles Brand requirement by type', () => {
    render(<CreateUserModal isOpen onClose={() => {}} branches={BRANCHES} defaultBranchSlug="makati" />);
    const dialog = screen.getByRole('dialog');

    for (const labelText of ['Type', 'Equipment Name', 'Brand and Model', 'Serial Number', 'Customer Name', 'Customer Email', 'SBSI Branch']) {
      const control = within(dialog).getByLabelText(labelText);
      expect(control).toBeRequired();
      const labelEl = dialog.querySelector(`label[for="${control.id}"]`);
      expect(labelEl?.parentElement?.querySelector('span.text-destructive')).toHaveTextContent('*');
    }

    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'software' } });
    const softwareVendor = within(dialog).getByLabelText('Vendor / Version (optional)');
    expect(softwareVendor).not.toBeRequired();
    const vendorLabel = dialog.querySelector(`label[for="${softwareVendor.id}"]`);
    expect(vendorLabel?.parentElement?.querySelector('span.text-destructive')).toBeNull();
  });
});
