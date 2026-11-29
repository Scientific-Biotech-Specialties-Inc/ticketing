import React, { useState, useEffect, useMemo } from 'react';
import { Building2, Search, X, Eye, Cpu, AlertTriangle } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import Pagination from '@/components/Pagination';
import { useToast } from '@/context/ToastContext';
import { listCustomers } from '@/services/superadminCustomerService';
import {
  CONTRACT_STATUSES,
  contractStatusLabel,
  contractStatusVariant,
  formatContractDate,
  itemSourceLabel,
  itemSourceVariant,
} from '@/utils/contractStatus';
import ItemManageActions from './ItemManageActions';

const SEARCH_DEBOUNCE_MS = 300;
const UNAVAILABLE = 'Unavailable';
const TYPE_LABEL = { service: 'Service', software: 'Software' };

function errorMessage(err, fallback) {
  return err?.response?.data?.message || fallback;
}

/**
 * Every customer item, one row per machine, filtered on the server by type, contract status and
 * search, and scoped by the header branch. Hand made items can be edited or deleted from the
 * detail dialog; onChanged lets the page reload after a change.
 */
export default function AllItemsTable({ branchScope, branchName, reloadKey = 0, branches = [], onChanged }) {
  const toast = useToast();

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [directoryAvailable, setDirectoryAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [selectedRow, setSelectedRow] = useState(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [filterContractStatus, setFilterContractStatus] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setCurrentPage(1);
  }, [branchScope, debouncedSearch, filterType, filterContractStatus, pageSize]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listCustomers({
      search: debouncedSearch,
      type: filterType,
      contract_status: filterContractStatus,
      branch_id: branchScope,
      page: currentPage,
      per_page: pageSize,
    })
      .then(({ rows: data, meta }) => {
        if (cancelled) return;
        setRows(data);
        setTotal(meta.total || 0);
        setDirectoryAvailable(meta.directory_available !== false);
      })
      .catch((err) => {
        if (cancelled) return;
        setRows([]);
        setTotal(0);
        toast.error(errorMessage(err, 'Could not load customers. Please try again.'), 'LOAD FAILED');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchScope, debouncedSearch, filterType, filterContractStatus, currentPage, pageSize, reloadKey]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (filterType !== 'all') count++;
    if (filterContractStatus !== 'all') count++;
    if (searchTerm.trim()) count++;
    return count;
  }, [filterType, filterContractStatus, searchTerm]);

  const handleClearFilters = () => {
    setSearchTerm('');
    setFilterType('all');
    setFilterContractStatus('all');
  };

  const cell = (value) => (value === null || value === undefined || value === '' ? '—' : value);
  const directoryCell = (value) => (directoryAvailable ? cell(value) : UNAVAILABLE);

  return (
    <div className="space-y-6">
      {/* Search and filters */}
      <div className="bg-surface rounded-2xl border border-slate-200/80 p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-muted-slate" />
            <Input
              type="text"
              aria-label="Search customers"
              placeholder="Search by hospital, email, item name, or serial number..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 h-10 w-full text-sm rounded-xl"
            />
            {searchTerm && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchTerm('')}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-slate hover:text-dark-slate"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          {activeFiltersCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClearFilters}
              className="text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700 h-10 px-4 self-end lg:self-auto"
            >
              <X className="w-4 h-4 mr-2" />
              Clear Filters ({activeFiltersCount})
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="filter-type" className="text-xs font-semibold text-slate-600 mb-2 block">Type</label>
            <select
              id="filter-type"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-200 bg-white px-2 text-xs text-dark-slate focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="all">All Types</option>
              <option value="service">Service</option>
              <option value="software">Software</option>
            </select>
          </div>
          <div>
            <label htmlFor="filter-contract-status" className="text-xs font-semibold text-slate-600 mb-2 block">Contract Status</label>
            <select
              id="filter-contract-status"
              value={filterContractStatus}
              onChange={(e) => setFilterContractStatus(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-200 bg-white px-2 text-xs text-dark-slate focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="all">All Contract Statuses</option>
              {CONTRACT_STATUSES.map((s) => (
                <option key={s} value={s}>{contractStatusLabel(s)}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Customer items table */}
      <div className="bg-surface rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-dark-slate">Customer Items</h2>
            <p className="text-xs text-muted-slate">
              {loading ? 'Loading…' : `Showing ${rows.length} of ${total} items`}
              {branchName ? ` • ${branchName}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-slate">
            <span>Rows per page:</span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-dark-slate focus:outline-none"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </div>
        </div>

        {!directoryAvailable && !loading && (
          <div className="px-6 py-2 text-xs text-amber-900 bg-amber-50 border-b border-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            Customer service is unavailable, so hospital and email are not shown right now.
          </div>
        )}

        {loading ? (
          <div className="p-6" data-testid="customers-skeleton">
            <DataTableSkeleton columns={8} rows={pageSize > 10 ? 8 : 5} />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <Building2 className="w-12 h-12 text-slate-300 mx-auto mb-4" />
            <h3 className="text-base font-semibold text-dark-slate">No Customer Items Found</h3>
            <p className="text-xs text-muted-slate max-w-md mx-auto mt-2">
              {activeFiltersCount > 0
                ? 'No items match your search or filters. Try clearing them.'
                : 'No customer items yet. Use Create User to add the first one.'}
            </p>
            {activeFiltersCount > 0 && (
              <Button variant="outline" size="sm" onClick={handleClearFilters} className="mt-4">
                Clear All Filters
              </Button>
            )}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Hospital / Account</TableHead>
                <TableHead>Item</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Serial Number</TableHead>
                <TableHead>SBSI Branch</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Contract Status</TableHead>
                <TableHead className="w-[64px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.machine_id} className="hover:bg-slate-50/70 transition-colors">
                  <TableCell>
                    <div className="font-semibold text-sm text-dark-slate">{directoryCell(row.hospital_name)}</div>
                    <div className="text-xs text-muted-slate truncate max-w-[240px]" title={row.email || ''}>
                      {directoryCell(row.email)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="text-sm font-medium text-dark-slate">{row.item_name}</div>
                    {row.brand && <div className="text-xs text-muted-slate">{row.brand}</div>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={row.type === 'software' ? 'medium-violet' : 'medium-info'} size="sm">
                      {TYPE_LABEL[row.type] || row.type}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-slate-600">{row.type === 'software' ? '' : cell(row.serial_number)}</TableCell>
                  <TableCell className="text-xs text-slate-700">{cell(row.branch_name || row.branch_id)}</TableCell>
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
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSelectedRow(row)}
                      className="h-8 w-8 p-0 text-slate-500 hover:text-accent hover:bg-blue-50"
                      title="View details"
                      aria-label={`View details for ${row.item_name}`}
                    >
                      <Eye className="w-4 h-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {!loading && total > 0 && (
          <div className="px-6 py-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-muted-slate">
              Showing page <span className="font-semibold text-dark-slate">{currentPage}</span> of{' '}
              <span className="font-semibold text-dark-slate">{totalPages}</span> ({total} total items)
            </div>
            <Pagination
              currentPage={currentPage}
              totalPages={totalPages}
              totalItems={total}
              itemsPerPage={pageSize}
              onPageChange={setCurrentPage}
            />
          </div>
        )}
      </div>

      {/* Item detail modal */}
      {selectedRow && (
        <Dialog open={!!selectedRow} onOpenChange={(open) => !open && setSelectedRow(null)}>
          <DialogContent className="max-w-2xl w-[95vw] p-6 font-sans rounded-2xl bg-white border border-slate-200/80 shadow-2xl">
            <div className="flex items-start gap-4 pb-4 border-b border-slate-100">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-blue-50 text-accent">
                <Building2 className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0 pr-6">
                <DialogTitle className="text-xl font-bold text-dark-slate">{directoryCell(selectedRow.hospital_name)}</DialogTitle>
                <DialogDescription className="text-xs text-muted-slate">
                  {directoryCell(selectedRow.email)} • {cell(selectedRow.branch_name || selectedRow.branch_id)}
                </DialogDescription>
              </div>
            </div>

            <div className="py-2 max-h-[65vh] overflow-y-auto space-y-4 text-xs">
              <div className="bg-slate-50 rounded-xl p-4 border border-slate-100 space-y-4">
                <h4 className="font-bold text-dark-slate text-sm flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-accent" />
                  {TYPE_LABEL[selectedRow.type] || 'Item'} Details
                </h4>
                <dl className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {[
                    [selectedRow.type === 'software' ? 'Software Name' : 'Equipment Name', selectedRow.item_name],
                    [selectedRow.type === 'software' ? 'Vendor / Version' : 'Brand and Model', selectedRow.brand],
                    ...(selectedRow.type === 'software' ? [] : [['Serial Number', selectedRow.serial_number]]),
                    ['Type', TYPE_LABEL[selectedRow.type]],
                    ['SBSI Branch', selectedRow.branch_name || selectedRow.branch_id],
                    ['Source', itemSourceLabel(selectedRow.source)],
                    ['Contract Status', contractStatusLabel(selectedRow.contract_status)],
                    ['Contract Code', selectedRow.contract_code],
                    ['Contract Start Date', selectedRow.contract_start_date ? formatContractDate(selectedRow.contract_start_date) : null],
                    ['Contract End Date', selectedRow.contract_end_date ? formatContractDate(selectedRow.contract_end_date) : null],
                    ['Added', selectedRow.created_at ? new Date(selectedRow.created_at).toLocaleDateString() : null],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-muted-slate">{label}</dt>
                      <dd className="font-medium text-dark-slate break-words">{cell(value)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 flex justify-end">
              <ItemManageActions
                item={selectedRow}
                branches={branches}
                onChanged={() => {
                  setSelectedRow(null);
                  onChanged?.();
                }}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
