import React, { useState, useEffect } from 'react';
import { Building2, Search, X, Eye, AlertTriangle, RotateCcw } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { InfoTooltip } from '@/components/ui/tooltip';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import Pagination from '@/components/Pagination';
import { listDirectory } from '@/services/superadminCustomerService';
import { CONTRACT_STATUSES, contractStatusLabel, contractStatusVariant } from '@/utils/contractStatus';

const SEARCH_DEBOUNCE_MS = 300;

/** "Expired · 9 Active · 1 No Contract": the other states present, after the headline badge. */
export function healthCountsText(health) {
  const counts = health?.counts || {};
  return CONTRACT_STATUSES
    .filter((s) => s !== health?.worst && (counts[s] || 0) > 0)
    .map((s) => `${counts[s]} ${contractStatusLabel(s)}`)
    .join(' · ');
}

export function ContractHealth({ health }) {
  const worst = health?.worst || 'none';
  const rest = healthCountsText(health);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={contractStatusVariant(worst)} size="sm">{contractStatusLabel(worst)}</Badge>
      {rest && <span className="text-xs text-muted-slate">· {rest}</span>}
    </div>
  );
}

export function BranchCell({ branch, otherBranches = [] }) {
  if (!branch) return <span className="text-xs text-muted-slate">—</span>;
  return (
    <div className="flex items-center gap-2 text-xs text-slate-700">
      <span>{branch.name}</span>
      {otherBranches.length > 0 && (
        <InfoTooltip content={[branch, ...otherBranches].map((b) => b.name).join(', ')}>
          <button
            type="button"
            className="text-accent font-semibold hover:underline focus:outline-none focus:ring-2 focus:ring-accent rounded"
            aria-label={`Also on ${otherBranches.map((b) => b.name).join(', ')}`}
            onClick={(e) => e.stopPropagation()}
          >
            +{otherBranches.length} more
          </button>
        </InfoTooltip>
      )}
    </div>
  );
}

/**
 * One row per hospital: primary email, main branch, logins, items and contract health.
 * Server side search (hospital name or any login email) and pagination; the header branch scopes it.
 */
export default function HospitalDirectoryTable({ branchScope, branchName, reloadKey = 0, onOpen }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [status, setStatus] = useState('active');
  const [sort, setSort] = useState('recent');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setCurrentPage(1);
  }, [branchScope, debouncedSearch, pageSize, status, sort]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    listDirectory({ search: debouncedSearch, branch_id: branchScope, status, sort, page: currentPage, per_page: pageSize })
      .then(({ rows: data, meta }) => {
        if (cancelled) return;
        setRows(data);
        setTotal(meta.total || 0);
      })
      .catch(() => {
        if (cancelled) return;
        setRows([]);
        setTotal(0);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [branchScope, debouncedSearch, status, sort, currentPage, pageSize, reloadKey, retryKey]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-6">
      <div className="bg-surface rounded-2xl border border-slate-200/80 p-4 sm:p-6 shadow-sm">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-muted-slate" />
          <Input
            type="text"
            aria-label="Search hospitals"
            placeholder="Search by hospital name or any login email..."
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
      </div>

      <div className="bg-surface rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-dark-slate">Customers</h2>
            <p className="text-xs text-muted-slate">
              {loading ? 'Loading…' : `Showing ${rows.length} of ${total} hospitals`}
              {branchName ? ` • ${branchName}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-slate">
            <span>Sort:</span>
            <select
              aria-label="Sort hospitals"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-dark-slate focus:outline-none"
            >
              <option value="recent">Recently Added</option>
              <option value="name_asc">A to Z</option>
              <option value="name_desc">Z to A</option>
            </select>
            <span className="ml-2">Status:</span>
            <select
              aria-label="Hospital status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-dark-slate focus:outline-none"
            >
              <option value="active">Active</option>
              <option value="inactive">Deactivated</option>
              <option value="all">All</option>
            </select>
            <span className="ml-2">Rows per page:</span>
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

        {loading ? (
          <div className="p-6" data-testid="directory-skeleton">
            <DataTableSkeleton columns={6} rows={pageSize > 10 ? 8 : 5} />
          </div>
        ) : failed ? (
          <div className="p-12 text-center" role="alert">
            <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-4" />
            <h3 className="text-base font-semibold text-dark-slate">Customer directory is unavailable</h3>
            <p className="text-xs text-muted-slate max-w-md mx-auto mt-2">
              Customer service did not answer. The All Items view still works.
            </p>
            <Button variant="outline" size="sm" onClick={() => setRetryKey((k) => k + 1)} className="mt-4 gap-2">
              <RotateCcw className="w-4 h-4" />
              Retry
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <Building2 className="w-12 h-12 text-slate-300 mx-auto mb-4" />
            <h3 className="text-base font-semibold text-dark-slate">No Hospitals Found</h3>
            <p className="text-xs text-muted-slate max-w-md mx-auto mt-2">
              {searchTerm.trim()
                ? 'No hospital or login email matches your search.'
                : status === 'inactive'
                  ? 'No deactivated hospitals in this scope.'
                  : 'No hospitals in this scope yet.'}
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Hospital / Account</TableHead>
                <TableHead>SBSI Branch</TableHead>
                <TableHead>Users</TableHead>
                <TableHead>Equipment</TableHead>
                <TableHead>Contract Health</TableHead>
                <TableHead className="w-[64px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.organization_id}
                  className="hover:bg-slate-50/70 transition-colors cursor-pointer"
                  onClick={() => onOpen?.(row)}
                >
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-dark-slate">{row.name}</span>
                      {row.is_active === false && <Badge variant="medium-muted" size="sm">Deactivated</Badge>}
                    </div>
                    <div className="text-xs text-muted-slate truncate max-w-[240px]" title={row.primary_email || ''}>
                      {row.primary_email || '—'}
                    </div>
                  </TableCell>
                  <TableCell>
                    <BranchCell branch={row.branch} otherBranches={row.other_branches || []} />
                  </TableCell>
                  <TableCell className="text-xs text-slate-700">
                    {row.user_count} email{row.user_count === 1 ? '' : 's'}
                  </TableCell>
                  <TableCell className="text-xs text-slate-700">{row.equipment_count}</TableCell>
                  <TableCell>
                    <ContractHealth health={row.health} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen?.(row);
                      }}
                      className="h-8 w-8 p-0 text-slate-500 hover:text-accent hover:bg-blue-50"
                      title="View details"
                      aria-label={`View details for ${row.name}`}
                    >
                      <Eye className="w-4 h-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {!loading && !failed && total > 0 && (
          <div className="px-6 py-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-muted-slate">
              Showing page <span className="font-semibold text-dark-slate">{currentPage}</span> of{' '}
              <span className="font-semibold text-dark-slate">{totalPages}</span> ({total} hospitals)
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
    </div>
  );
}
