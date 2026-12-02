import React, { useEffect, useState } from 'react';
import { UserPlus, Archive, ArchiveRestore, Trash2, Lock } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useToast } from '@/context/ToastContext';
import { getOrganization, setOrganizationStatus, deleteOrganization } from '@/services/superadminCustomerService';
import { BranchCell } from './HospitalDirectoryTable';
import EquipmentTab from './EquipmentTab';
import ContractsTab from './ContractsTab';
import UsersTab from './UsersTab';
import CreateUserModal from './CreateUserModal';

const TABS = [
  { id: 'equipment', label: 'Equipment' },
  { id: 'contracts', label: 'Contracts' },
  { id: 'users', label: 'Emails / Users' },
];

/** Confirmation copy for each hospital action. */
export function hospitalActionCopy(action, name, userCount = 0) {
  if (action === 'deactivate') {
    return {
      title: 'Deactivate this hospital?',
      description: `${name} will be hidden from hospital pickers and no new items, logins or contracts can be added. Its logins, items, tickets and reports stay as they are, and you can reactivate it at any time.`,
      confirmLabel: 'Deactivate',
      variant: 'warning',
    };
  }
  if (action === 'reactivate') {
    return {
      title: 'Reactivate this hospital?',
      description: `${name} will appear in hospital pickers again and can take new items, logins and contracts.`,
      confirmLabel: 'Reactivate',
      variant: 'primary',
    };
  }
  return {
    title: 'Delete this hospital permanently?',
    description: `${name} and its ${userCount} login${userCount === 1 ? '' : 's'} will be deleted. This cannot be undone.`,
    confirmLabel: 'Delete Hospital',
    variant: 'destructive',
  };
}

/**
 * Centered modal for one hospital: header (name, branch, + Create User, hospital actions) and the
 * Equipment, Contracts and Emails / Users tabs. The header and tab bar stay fixed while the tab
 * body scrolls. Any change reloads the modal and tells the directory.
 *
 * Hospital actions: an active hand made hospital can be deactivated (soft delete); a deactivated
 * one can be reactivated, or deleted when nothing is attached. CMS hospitals offer neither.
 */
export default function CustomerDetailModal({ organization, open, onClose, onChanged, branches = [], defaultBranchSlug = '' }) {
  const toast = useToast();
  const organizationId = organization?.organization_id;
  const [header, setHeader] = useState(organization);
  const [headerLoading, setHeaderLoading] = useState(false);
  const [tab, setTab] = useState('equipment');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [acting, setActing] = useState(false);

  useEffect(() => {
    if (open) {
      setTab('equipment');
      setHeader(organization);
    }
  }, [open, organization]);

  useEffect(() => {
    if (!open || !organizationId) return undefined;
    let cancelled = false;
    setHeaderLoading(true);
    getOrganization(organizationId)
      .then((data) => {
        if (!cancelled && data) setHeader(data);
      })
      .catch(() => {
        // Keep the directory row as the header; the tabs show their own errors.
      })
      .finally(() => {
        if (!cancelled) setHeaderLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, organizationId, reloadKey]);

  const changed = () => {
    setReloadKey((k) => k + 1);
    onChanged?.();
  };

  const name = header?.name || organization?.name || '';
  const isActive = header?.is_active !== false;
  // Only the drawer's own header call carries is_cms and delete_blockers; the directory row does not.
  const actionsReady = Array.isArray(header?.delete_blockers);
  const isCms = header?.is_cms === true;
  const deleteBlocker = (header?.delete_blockers || []).find((b) => b.code !== 'hospital_active');

  const runAction = async () => {
    if (!pendingAction || !organizationId) return;
    setActing(true);
    try {
      if (pendingAction === 'delete') {
        await deleteOrganization(organizationId);
        toast.success(`${name} was deleted.`, 'HOSPITAL DELETED');
        setPendingAction(null);
        onChanged?.();
        onClose?.();
        return;
      }
      const activate = pendingAction === 'reactivate';
      await setOrganizationStatus(organizationId, activate);
      toast.success(
        activate ? `${name} is active again.` : `${name} was deactivated.`,
        activate ? 'REACTIVATED' : 'DEACTIVATED'
      );
      setPendingAction(null);
      changed();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not update the hospital. Please try again.', 'UPDATE FAILED');
    } finally {
      setActing(false);
    }
  };

  const copy = pendingAction ? hospitalActionCopy(pendingAction, name, header?.user_count || 0) : null;

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && onClose?.()}>
        <DialogContent className="max-w-5xl w-[95vw] h-[85vh] p-0 gap-0 overflow-hidden flex flex-col">
          <DialogHeader className="space-y-0 gap-2 text-left border-b border-slate-100 px-6 py-4 pr-16">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>{name || <Skeleton className="h-6 w-48" />}</DialogTitle>
                  {!isActive && <Badge variant="medium-muted" size="sm">Deactivated</Badge>}
                  {isCms && (
                    <span className="flex items-center gap-2 text-xs text-muted-slate"><Lock className="w-4 h-4" />Managed by CMS</span>
                  )}
                </div>
                <DialogDescription asChild>
                  <div className="flex flex-wrap items-center gap-2">
                    {headerLoading && !header?.branch ? (
                      <Skeleton className="h-4 w-32" />
                    ) : (
                      <BranchCell branch={header?.branch} otherBranches={header?.other_branches || []} />
                    )}
                  </div>
                </DialogDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {actionsReady && !isCms && isActive && (
                  <Button variant="outline" size="sm" onClick={() => setPendingAction('deactivate')} className="h-8 px-4 gap-2 text-xs">
                    <Archive className="w-4 h-4" />
                    Deactivate
                  </Button>
                )}
                {actionsReady && !isActive && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setPendingAction('reactivate')} className="h-8 px-4 gap-2 text-xs">
                      <ArchiveRestore className="w-4 h-4" />
                      Reactivate
                    </Button>
                    {!isCms && (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => setPendingAction('delete')}
                        disabled={!!deleteBlocker}
                        title={deleteBlocker?.message || 'Delete this hospital permanently'}
                        className="h-8 px-4 gap-2 text-xs"
                      >
                        <Trash2 className="w-4 h-4" />
                        Delete
                      </Button>
                    )}
                  </>
                )}
                {isActive && (
                  <Button size="sm" onClick={() => setCreateOpen(true)} className="h-8 px-4 gap-2 text-xs" disabled={!organizationId}>
                    <UserPlus className="w-4 h-4" />
                    Create User
                  </Button>
                )}
              </div>
            </div>

            {actionsReady && !isActive && (
              <p className="flex items-center gap-2 text-xs text-muted-slate" role="note">
                <Lock className="w-4 h-4 shrink-0" />
                {deleteBlocker
                  ? `Deactivated: no new items, logins or contracts. Can't be deleted: ${deleteBlocker.message}`
                  : 'Deactivated: no new items, logins or contracts. Nothing is attached, so it can be deleted.'}
              </p>
            )}

            <div role="tablist" aria-label="Hospital sections" className="flex gap-4 border-b border-slate-100 -mb-4 pt-2">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`hospital-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls={`hospital-panel-${t.id}`}
                  onClick={() => setTab(t.id)}
                  className={`pb-2 text-sm font-semibold border-b-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-t ${
                    tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-slate hover:text-dark-slate'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
            {organizationId && (
              <div role="tabpanel" id={`hospital-panel-${tab}`} aria-labelledby={`hospital-tab-${tab}`} className="pt-4">
                {tab === 'equipment' && <EquipmentTab organizationId={organizationId} reloadKey={reloadKey} branches={branches} onChanged={changed} />}
                {tab === 'contracts' && (
                  <ContractsTab organizationId={organizationId} branches={branches} reloadKey={reloadKey} onChanged={onChanged} />
                )}
                {tab === 'users' && (
                  <UsersTab organizationId={organizationId} organizationName={name} reloadKey={reloadKey} onChanged={onChanged} />
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmationModal
        isOpen={!!pendingAction}
        onClose={() => !acting && setPendingAction(null)}
        onConfirm={runAction}
        title={copy?.title || ''}
        description={copy?.description || ''}
        confirmLabel={copy?.confirmLabel || 'Confirm'}
        cancelLabel="Cancel"
        variant={copy?.variant || 'primary'}
        loading={acting}
      />

      <CreateUserModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={changed}
        branches={branches}
        defaultBranchSlug={header?.branch?.slug || defaultBranchSlug}
        lockedOrganization={organizationId ? { id: organizationId, name } : null}
      />
    </>
  );
}
