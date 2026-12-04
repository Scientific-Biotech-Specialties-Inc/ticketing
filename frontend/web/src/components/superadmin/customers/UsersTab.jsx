import React, { useEffect, useState } from 'react';
import { AlertTriangle, RotateCcw, Users, UserX, UserCheck } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import { useToast } from '@/context/ToastContext';
import { getOrganizationUsers, setAccountStatus } from '@/services/superadminCustomerService';
import { peekOrganizationSection } from '@/services/organizationDetailCache';

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The confirmation text, warning when this is the hospital's last login that can sign in. */
export function deactivateMessage(user, users, hospitalName) {
  const activeCount = users.filter((u) => u.status === 'active').length;
  if (user.status === 'active' && activeCount === 1) {
    return `This is the last active email for ${hospitalName}. Nobody from this hospital will be able to sign in.`;
  }
  return `${user.email} will be signed out now and will not be able to sign in until reactivated.`;
}

/** Every login of the hospital, with Deactivate or Reactivate behind a confirmation. */
export default function UsersTab({ organizationId, organizationName, reloadKey = 0, onChanged }) {
  const toast = useToast();
  const cachedUsers = peekOrganizationSection('users', organizationId);
  const [users, setUsers] = useState(cachedUsers || []);
  const [loading, setLoading] = useState(!cachedUsers);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [pending, setPending] = useState(null); // { user, activate }
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const hit = peekOrganizationSection('users', organizationId);
    if (hit) {
      setUsers(hit);
      setFailed(false);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    getOrganizationUsers(organizationId)
      .then((data) => {
        if (!cancelled) setUsers(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, reloadKey, retryKey]);

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      await setAccountStatus(pending.user.client_id, pending.activate);
      toast.success(
        pending.activate ? `${pending.user.email} can sign in again.` : `${pending.user.email} was deactivated and signed out.`,
        pending.activate ? 'REACTIVATED' : 'DEACTIVATED'
      );
      setUsers((prev) => prev.map((u) => (u.client_id === pending.user.client_id ? { ...u, status: pending.activate ? 'active' : 'inactive' } : u)));
      setPending(null);
      onChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not change the account. Please try again.', 'UPDATE FAILED');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div data-testid="users-tab-skeleton"><DataTableSkeleton columns={5} rows={3} /></div>;
  }

  if (failed) {
    return (
      <div className="py-12 text-center" role="alert">
        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
        <p className="text-sm font-semibold text-dark-slate">Customer service is unavailable, so logins cannot be shown.</p>
        <Button variant="outline" size="sm" onClick={() => setRetryKey((k) => k + 1)} className="mt-4 gap-2">
          <RotateCcw className="w-4 h-4" />
          Retry
        </Button>
      </div>
    );
  }

  if (users.length === 0) {
    return (
      <div className="py-12 text-center">
        <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
        <p className="text-sm text-muted-slate">This hospital has no logins yet.</p>
      </div>
    );
  }

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Created</TableHead>
            <TableHead>Tickets</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((user) => {
            const active = user.status === 'active';
            return (
              <TableRow key={user.client_id}>
                <TableCell className="text-sm text-dark-slate break-all">{user.email}</TableCell>
                <TableCell>
                  <Badge variant={active ? 'medium-success' : 'medium-muted'} size="sm">{active ? 'Active' : 'Inactive'}</Badge>
                </TableCell>
                <TableCell className="text-xs text-slate-700">{formatDate(user.created_at)}</TableCell>
                <TableCell className="text-xs text-slate-700">{user.ticket_count}</TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPending({ user, activate: !active })}
                    className={`h-8 px-4 gap-2 text-xs ${active ? 'text-rose-700 hover:bg-rose-50' : 'text-emerald-700 hover:bg-emerald-50'}`}
                  >
                    {active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                    {active ? 'Deactivate' : 'Reactivate'}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <ConfirmationModal
        isOpen={!!pending}
        onClose={() => !saving && setPending(null)}
        onConfirm={confirm}
        title={pending?.activate ? 'Reactivate this login?' : 'Deactivate this login?'}
        description={pending
          ? (pending.activate ? `${pending.user.email} will be able to sign in again.` : deactivateMessage(pending.user, users, organizationName))
          : ''}
        confirmLabel={pending?.activate ? 'Reactivate' : 'Deactivate'}
        cancelLabel="Cancel"
        variant={pending?.activate ? 'primary' : 'destructive'}
        icon={pending?.activate ? <UserCheck className="h-6 w-6" /> : <UserX className="h-6 w-6" />}
        loading={saving}
      />
    </>
  );
}
