import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Search } from 'lucide-react';
import { getSuperAdminHistory } from '@/services/ticketService';
import useRealtimeRefresh from '@/hooks/useRealtimeRefresh';
import { PageHeader } from '@/components/ui/page-header';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import { DataTableSkeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import Pagination from '@/components/Pagination';

export default function SuperAdminHistory() {
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const itemsPerPage = 10;

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getSuperAdminHistory();
      setHistory(data || []);
    } catch (err) {
      console.error('Failed to load configuration history:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useRealtimeRefresh({
    refresh: loadHistory,
    channels: [{ name: 'ticket-updates', event: 'ticket.changed' }],
    intervalMs: 15000,
  });

  const filtered = useMemo(() => {
    if (!search.trim()) return history;
    const q = search.trim().toLowerCase();
    return history.filter(
      (log) =>
        (log.user || '').toLowerCase().includes(q) ||
        (log.action || '').toLowerCase().includes(q) ||
        (log.module || '').toLowerCase().includes(q) ||
        (log.target || '').toLowerCase().includes(q) ||
        (log.details || '').toLowerCase().includes(q)
    );
  }, [history, search]);

  useEffect(() => {
    setPage(1);
  }, [search]);

  const paginated = useMemo(() => {
    const start = (page - 1) * itemsPerPage;
    return filtered.slice(start, start + itemsPerPage);
  }, [filtered, page, itemsPerPage]);

  return (
    <div className="flex flex-col gap-6 w-full min-w-0 max-w-full">
      <PageHeader
        pattern="B"
        title="Configuration History"
        subtitle="Timeline of all equipment categories and priority level updates."
      />

      <div className="relative w-full">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-muted pointer-events-none" />
        <Input
          type="text"
          placeholder="Search history..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9 h-9 text-xs"
        />
      </div>

      <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
        {loading && filtered.length === 0 ? (
          <div className="p-4">
            <DataTableSkeleton columns={6} rows={6} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">Timestamp</TableHead>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">User</TableHead>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">Action</TableHead>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">Module</TableHead>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">Target</TableHead>
                  <TableHead className="whitespace-nowrap text-[11px] font-bold text-muted-slate uppercase tracking-wider py-2.5 px-3">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-xs text-slate-muted">
                      No history records found.
                    </TableCell>
                  </TableRow>
                ) : (
                  paginated.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="text-slate-muted whitespace-nowrap text-xs font-mono py-2.5 px-3">{log.timestamp}</TableCell>
                      <TableCell className="font-semibold text-slate-dark whitespace-nowrap text-xs py-2.5 px-3">{log.user}</TableCell>
                      <TableCell className="whitespace-nowrap py-2.5 px-3">
                        <Badge
                          size="sm"
                          variant={
                            log.action === 'Created'
                              ? 'success'
                              : log.action === 'Deleted'
                              ? 'destructive'
                              : 'info'
                          }
                        >
                          {log.action}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-slate-muted whitespace-nowrap text-xs py-2.5 px-3">{log.module}</TableCell>
                      <TableCell className="font-semibold text-slate-dark text-xs py-2.5 px-3 max-w-[200px]">
                        <span className="line-clamp-2 break-words" title={log.target}>
                          {log.target}
                        </span>
                      </TableCell>
                      <TableCell className="text-slate-muted text-xs py-2.5 px-3 break-words">{log.details}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        )}
        {!loading && filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-border bg-card flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              Showing {(page - 1) * itemsPerPage + 1} to{' '}
              {Math.min(page * itemsPerPage, filtered.length)} of {filtered.length} history records
            </span>
            <Pagination
              totalItems={filtered.length}
              itemsPerPage={itemsPerPage}
              currentPage={page}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>
    </div>
  );
}
