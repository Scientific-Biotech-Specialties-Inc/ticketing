import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('@/context/ToastContext', () => ({ useToast: () => toast }));

const api = {
  listDirectory: vi.fn(),
  getOrganization: vi.fn(),
  getOrganizationEquipment: vi.fn(),
  getOrganizationContracts: vi.fn(),
  getOrganizationUsers: vi.fn(),
  setAccountStatus: vi.fn(),
  deleteContract: vi.fn(),
  setOrganizationStatus: vi.fn(),
  deleteOrganization: vi.fn(),
};
vi.mock('@/services/superadminCustomerService', () => ({
  listDirectory: (...a) => api.listDirectory(...a),
  getOrganization: (...a) => api.getOrganization(...a),
  getOrganizationEquipment: (...a) => api.getOrganizationEquipment(...a),
  getOrganizationContracts: (...a) => api.getOrganizationContracts(...a),
  getOrganizationUsers: (...a) => api.getOrganizationUsers(...a),
  setAccountStatus: (...a) => api.setAccountStatus(...a),
  deleteContract: (...a) => api.deleteContract(...a),
  setOrganizationStatus: (...a) => api.setOrganizationStatus(...a),
  deleteOrganization: (...a) => api.deleteOrganization(...a),
  createContract: vi.fn(),
  updateContract: vi.fn(),
  setContractItems: vi.fn(),
  searchOrganizations: vi.fn().mockResolvedValue([]),
  checkCustomer: vi.fn(),
  createCustomerItem: vi.fn(),
}));

import HospitalDirectoryTable, { healthCountsText } from './HospitalDirectoryTable';
import CustomerDetailModal from './CustomerDetailModal';
import { deactivateMessage } from './UsersTab';
import { deleteContractMessage } from './ContractsTab';

const ROW = {
  organization_id: 7,
  name: "St. Luke's Medical Center",
  primary_email: 'one@stlukes.test',
  branch: { slug: 'makati', name: 'SBSI Makati Branch' },
  other_branches: [{ slug: 'cebu', name: 'SBSI Cebu Branch' }],
  user_count: 3,
  equipment_count: 11,
  health: { worst: 'expired', counts: { expired: 1, active: 9, none: 1, expiring: 0, upcoming: 0 } },
};

describe('HospitalDirectoryTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listDirectory.mockResolvedValue({ rows: [ROW], meta: { total: 1, page: 1, per_page: 10 } });
  });

  it('shows one row per hospital with branch, logins, items and health', async () => {
    const onOpen = vi.fn();
    render(<HospitalDirectoryTable branchScope="makati" onOpen={onOpen} />);
    expect(screen.getByTestId('directory-skeleton')).toBeInTheDocument();

    expect(await screen.findByText("St. Luke's Medical Center")).toBeInTheDocument();
    expect(screen.getByText('one@stlukes.test')).toBeInTheDocument();
    expect(screen.getByText('SBSI Makati Branch')).toBeInTheDocument();
    expect(screen.getByText('+1 more')).toBeInTheDocument();
    expect(screen.getByText('3 emails')).toBeInTheDocument();
    expect(screen.getByText('11')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('· 9 Active · 1 No Contract')).toBeInTheDocument();
    expect(api.listDirectory).toHaveBeenCalledWith(expect.objectContaining({ branch_id: 'makati', page: 1 }));

    fireEvent.click(screen.getByRole('button', { name: "View details for St. Luke's Medical Center" }));
    expect(onOpen).toHaveBeenCalledWith(ROW);
  });

  it('shows an error with Retry when customer service is down', async () => {
    api.listDirectory.mockRejectedValueOnce(new Error('502'));
    render(<HospitalDirectoryTable branchScope="" />);
    expect(await screen.findByText('Customer directory is unavailable')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText("St. Luke's Medical Center")).toBeInTheDocument();
  });

  it('a hospital with no items reads No Contract only', () => {
    expect(healthCountsText({ worst: 'none', counts: { none: 0 } })).toBe('');
  });
});

describe('CustomerDetailModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOrganization.mockResolvedValue(ROW);
    api.getOrganizationEquipment.mockResolvedValue({
      data: [{ machine_id: 1, item_name: 'Analyzer', brand: 'Sysmex', type: 'service', serial_number: 'SN-1', contract_status: 'active', registered_by_email: 'two@stlukes.test' }],
      directoryAvailable: true,
    });
    api.getOrganizationContracts.mockResolvedValue([
      { id: 3, contract_code: 'CMS-1', status: 'active', source: 'cms', items: [], shared_with_other_hospital: false },
      { id: 4, contract_code: 'MAN-1', status: 'expiring', source: 'manual', items: [{ machine_id: 1, item_name: 'Analyzer', serial_number: 'SN-1' }], shared_with_other_hospital: false },
      { id: 5, contract_code: 'SHR-1', status: 'active', source: 'manual', items: [], shared_with_other_hospital: true },
    ]);
    api.getOrganizationUsers.mockResolvedValue([
      { client_id: 11, email: 'one@stlukes.test', status: 'active', created_at: '2026-02-01T00:00:00Z', ticket_count: 2 },
      { client_id: 12, email: 'gone@stlukes.test', status: 'inactive', created_at: '2026-01-01T00:00:00Z', ticket_count: 0 },
    ]);
    api.setAccountStatus.mockResolvedValue({ client_id: 11, status: 'inactive', is_last_active: true });
  });

  it('opens on Equipment with the registering email, then shows contracts and users', async () => {
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} />);

    expect(await screen.findByText('two@stlukes.test')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Contracts' }));
    expect(await screen.findByText('CMS-1')).toBeInTheDocument();
    expect(screen.getByText('Managed by CMS')).toBeInTheDocument();
    expect(screen.getByText('Shared With Another Hospital')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete MAN-1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete CMS-1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete SHR-1' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Emails / Users' }));
    expect(await screen.findByText('gone@stlukes.test')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reactivate/ })).toBeInTheDocument();
  });

  it('warns before deactivating the last active login and calls the API on confirm', async () => {
    const onChanged = vi.fn();
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Emails / Users' }));
    fireEvent.click(await screen.findByRole('button', { name: /Deactivate/ }));

    expect(await screen.findByText("This is the last active email for St. Luke's Medical Center. Nobody from this hospital will be able to sign in.")).toBeInTheDocument();
    const confirmButtons = screen.getAllByRole('button', { name: 'Deactivate' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(api.setAccountStatus).toHaveBeenCalledWith(11, false));
    expect(onChanged).toHaveBeenCalled();
  });

  it('Create User from the modal locks the hospital', async () => {
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Create User/ }));

    const field = await screen.findByLabelText('Customer Name');
    expect(field).toHaveValue("St. Luke's Medical Center");
    expect(field).toHaveAttribute('readonly');
    expect(screen.queryByRole('combobox', { name: 'Customer Name' })).not.toBeInTheDocument();
  });
});

describe('CustomerDetailModal hospital actions', () => {
  const lastButton = (name) => {
    const buttons = screen.getAllByRole('button', { name });
    return buttons[buttons.length - 1];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    api.getOrganizationEquipment.mockResolvedValue({ data: [], directoryAvailable: true });
    api.getOrganizationContracts.mockResolvedValue([]);
    api.getOrganizationUsers.mockResolvedValue([]);
    api.setOrganizationStatus.mockResolvedValue({ organization_id: 7, is_active: false });
    api.deleteOrganization.mockResolvedValue({ deleted_accounts: 3 });
  });

  it('deactivates an active hand made hospital after confirmation', async () => {
    api.getOrganization.mockResolvedValue({ ...ROW, is_active: true, is_cms: false, delete_blockers: [{ code: 'hospital_active', message: 'Deactivate first.' }] });
    const onChanged = vi.fn();
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} onChanged={onChanged} />);

    fireEvent.click(await screen.findByRole('button', { name: /Deactivate/ }));
    expect(await screen.findByText(/will be hidden from hospital pickers/)).toBeInTheDocument();
    fireEvent.click(lastButton('Deactivate'));

    await waitFor(() => expect(api.setOrganizationStatus).toHaveBeenCalledWith(7, false));
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
  });

  it('offers no deactivate or delete for a CMS hospital', async () => {
    api.getOrganization.mockResolvedValue({ ...ROW, is_active: true, is_cms: true, delete_blockers: [] });
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} />);

    expect(await screen.findByText('Managed by CMS')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Deactivate/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create User/ })).toBeInTheDocument();
  });

  it('a deactivated hospital with tickets can be reactivated but not deleted, and says why', async () => {
    api.getOrganization.mockResolvedValue({
      ...ROW, is_active: false, is_cms: false,
      delete_blockers: [{ code: 'hospital_has_tickets', message: 'Has 4 ticket(s), so it can only be deactivated.' }],
    });
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} />);

    expect(await screen.findByText(/Can't be deleted: Has 4 ticket\(s\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Delete$/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Create User/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reactivate/ }));
    fireEvent.click(lastButton('Reactivate'));
    await waitFor(() => expect(api.setOrganizationStatus).toHaveBeenCalledWith(7, true));
  });

  it('deletes a deactivated hospital with nothing attached and closes', async () => {
    api.getOrganization.mockResolvedValue({ ...ROW, is_active: false, is_cms: false, delete_blockers: [] });
    const onClose = vi.fn();
    const onChanged = vi.fn();
    render(<CustomerDetailModal organization={ROW} open onClose={onClose} onChanged={onChanged} />);

    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    expect(await screen.findByText("St. Luke's Medical Center and its 3 logins will be deleted. This cannot be undone.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Hospital' }));

    await waitFor(() => expect(api.deleteOrganization).toHaveBeenCalledWith(7));
    expect(onClose).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows the server message when an action is refused', async () => {
    api.getOrganization.mockResolvedValue({ ...ROW, is_active: true, is_cms: false, delete_blockers: [] });
    api.setOrganizationStatus.mockRejectedValueOnce({ response: { data: { message: 'This hospital is managed by the CMS and cannot be deactivated here.' } } });
    render(<CustomerDetailModal organization={ROW} open onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /Deactivate/ }));
    fireEvent.click(lastButton('Deactivate'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This hospital is managed by the CMS and cannot be deactivated here.', 'UPDATE FAILED'));
  });
});

describe('HospitalDirectoryTable status filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listDirectory.mockResolvedValue({ rows: [{ ...ROW, is_active: false }], meta: { total: 1, page: 1, per_page: 10 } });
  });

  it('asks for active hospitals by default, can switch to deactivated, and badges them', async () => {
    render(<HospitalDirectoryTable branchScope="" />);
    expect(await screen.findByText('Deactivated')).toBeInTheDocument();
    expect(api.listDirectory).toHaveBeenCalledWith(expect.objectContaining({ status: 'active' }));

    fireEvent.change(screen.getByLabelText('Hospital status'), { target: { value: 'inactive' } });
    await waitFor(() => expect(api.listDirectory).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'inactive', page: 1 })));
  });
});

describe('confirmation texts', () => {
  it('names how many items a contract delete leaves uncovered', () => {
    expect(deleteContractMessage({ contract_code: 'MAN-1', items: [{}, {}] })).toBe('Delete MAN-1? 2 items will be left with no contract.');
    expect(deleteContractMessage({ contract_code: 'MAN-2', items: [] })).toBe('Delete MAN-2? It covers no items.');
  });

  it('only warns about the last active login when it is the last one', () => {
    const users = [{ email: 'a', status: 'active' }, { email: 'b', status: 'active' }];
    expect(deactivateMessage(users[0], users, 'X')).not.toMatch(/last active/);
  });
});
