import React, { useState } from 'react';
import { UserPlus } from 'lucide-react';

import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { OriginPillToggle } from '@/components/ui/OriginPillToggle';
import { useBranch } from '@/context/BranchContext';
import HospitalDirectoryTable from '@/components/superadmin/customers/HospitalDirectoryTable';
import AllItemsTable from '@/components/superadmin/customers/AllItemsTable';
import CustomerDetailModal from '@/components/superadmin/customers/CustomerDetailModal';
import CreateUserModal from '@/components/superadmin/customers/CreateUserModal';

const VIEWS = ['CUSTOMERS', 'ALL ITEMS'];

/** The header branch, when one specific branch is selected (not All Branches). */
function headerBranchSlug(selectedBranch, isAllBranches, GLOBAL_BRANCH) {
  if (isAllBranches || !selectedBranch || selectedBranch === GLOBAL_BRANCH) return '';
  return String(selectedBranch.slug || selectedBranch.id || '');
}

/**
 * Super Admin Customers page: a hospital directory (one row per hospital, with a detail modal)
 * and the flat All Items table, both scoped by the header branch.
 */
export default function SuperAdminCMSIntegration() {
  const { branches, selectedBranch, isAllBranches, GLOBAL_BRANCH } = useBranch();
  const branchScope = headerBranchSlug(selectedBranch, isAllBranches, GLOBAL_BRANCH);
  const branchName = !isAllBranches && selectedBranch?.name ? selectedBranch.name : '';

  const [view, setView] = useState('customers');
  const [reloadKey, setReloadKey] = useState(0);
  const [openOrganization, setOpenOrganization] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);

  const reload = () => setReloadKey((k) => k + 1);

  return (
    <div className="w-full space-y-6 pb-12 font-sans">
      <PageHeader
        title="Customers"
        subtitle="Hospitals, their logins, and the service and software items they can report problems on."
        showClock={false}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="default" size="sm" onClick={() => setCreateOpen(true)} className="h-9 px-4 gap-2">
              <UserPlus className="w-4 h-4" />
              Create User
            </Button>
          </div>
        }
      />

      <OriginPillToggle
        value={view === 'customers' ? 'CUSTOMERS' : 'ALL ITEMS'}
        options={VIEWS}
        ariaLabel="Customers view"
        onChange={(next) => setView(next === 'all items' ? 'items' : 'customers')}
      />

      {view === 'customers' ? (
        <HospitalDirectoryTable
          branchScope={branchScope}
          branchName={branchName}
          reloadKey={reloadKey}
          onOpen={(row) => setOpenOrganization(row)}
        />
      ) : (
        <AllItemsTable branchScope={branchScope} branchName={branchName} reloadKey={reloadKey} branches={branches} onChanged={reload} />
      )}

      <CustomerDetailModal
        organization={openOrganization}
        open={!!openOrganization}
        onClose={() => setOpenOrganization(null)}
        onChanged={reload}
        branches={branches}
        defaultBranchSlug={branchScope}
      />

      <CreateUserModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={reload}
        branches={branches}
        defaultBranchSlug={branchScope}
      />
    </div>
  );
}
