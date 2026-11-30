import React, { useEffect, useState } from 'react';
import { AlertTriangle, RotateCcw, Cpu } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import { getOrganizationEquipment } from '@/services/superadminCustomerService';
import { peekOrganizationSection } from '@/services/organizationDetailCache';
import { contractStatusLabel, contractStatusVariant, itemSourceLabel, itemSourceVariant } from '@/utils/contractStatus';
import ItemManageActions from './ItemManageActions';

const UNAVAILABLE = 'Unavailable';

/**
 * Every item of the hospital with its source, contract status and the login that registered it.
 * Hand made items can be edited or deleted from their row; the rest show who manages them.
 */
export default function EquipmentTab({ organizationId, reloadKey = 0, branches = [], onChanged }) {
  const cached = peekOrganizationSection('equipment', organizationId);
  const [rows, setRows] = useState(cached?.data || []);
  const [directoryAvailable, setDirectoryAvailable] = useState(cached?.directoryAvailable ?? true);
  const [loading, setLoading] = useState(!cached);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    const hit = peekOrganizationSection('equipment', organizationId);
    if (hit) {
      setRows(hit.data);
      setDirectoryAvailable(hit.directoryAvailable);
      setFailed(false);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    getOrganizationEquipment(organizationId)
      .then(({ data, directoryAvailable: available }) => {
        if (cancelled) return;
        setRows(data);
        setDirectoryAvailable(available);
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

  if (loading) {
    return <div data-testid="equipment-tab-skeleton"><DataTableSkeleton columns={8} rows={4} /></div>;
  }

  if (failed) {
    return (
      <div className="py-12 text-center" role="alert">
        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
        <p className="text-sm font-semibold text-dark-slate">Could not load equipment.</p>
        <Button variant="outline" size="sm" onClick={() => setRetryKey((k) => k + 1)} className="mt-4 gap-2">
          <RotateCcw className="w-4 h-4" />
          Retry
        </Button>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="py-12 text-center">
        <Cpu className="w-8 h-8 text-slate-300 mx-auto mb-2" />
        <p className="text-sm text-muted-slate">This hospital has no equipment yet.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!directoryAvailable && (
        <div className="px-4 py-2 rounded-lg text-xs text-amber-900 bg-amber-50 border border-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          Customer service is unavailable, so the registering email is not shown right now.
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead>Brand</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Serial Number</TableHead>
            <TableHead>Source</TableHead>
            <TableHead>Contract Status</TableHead>
            <TableHead>Registered By</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.machine_id}>
              <TableCell className="text-sm font-medium text-dark-slate">{row.item_name}</TableCell>
              <TableCell className="text-xs text-slate-700">{row.brand || '—'}</TableCell>
              <TableCell>
                <Badge variant={row.type === 'software' ? 'medium-violet' : 'medium-info'} size="sm">
                  {row.type === 'software' ? 'Software' : 'Service'}
                </Badge>
              </TableCell>
              <TableCell className="font-mono text-xs text-slate-600">{row.serial_number || '—'}</TableCell>
              <TableCell>
                <Badge variant={itemSourceVariant(row.source)} size="sm">
                  {/* Element child keeps the CMS and CRMS acronyms; Badge title cases plain strings. */}
                  <span>{itemSourceLabel(row.source)}</span>
                </Badge>
              </TableCell>
              <TableCell>
                <Badge variant={contractStatusVariant(row.contract_status)} size="sm">
                  {contractStatusLabel(row.contract_status)}
                </Badge>
              </TableCell>
              <TableCell className="text-xs text-slate-700 break-all">
                {directoryAvailable ? (row.registered_by_email || '—') : UNAVAILABLE}
              </TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <ItemManageActions item={row} branches={branches} onChanged={onChanged} compact />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
