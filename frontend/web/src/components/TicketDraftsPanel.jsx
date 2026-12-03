import React, { useState } from 'react';
import { Edit3, FileText, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { DataTableEmptyState, DataTableSkeleton } from '@/components/ui/data-table';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** Saved ticket drafts on the staff My Tickets page. */
export default function TicketDraftsPanel({ drafts, loading, getEquipment, getCategory, formatDate, onContinue, onDelete }) {
  const [draftToDelete, setDraftToDelete] = useState(null);

  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-surface shadow-xs">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Title</TableHead>
            <TableHead>Equipment / Software</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Last Saved</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {drafts.length === 0 && loading && <DataTableSkeleton columns={5} rows={3} />}
          {drafts.length === 0 && !loading && (
            <DataTableEmptyState
              colSpan={5}
              icon={FileText}
              title="No saved drafts"
              description="When creating a ticket, click Save as Draft to finish it later."
            />
          )}
          {drafts.map((draft) => (
            <TableRow key={draft.id}>
              <TableCell className="max-w-[280px]">
                <p className="truncate font-medium text-dark-slate" title={draft.title}>{draft.title}</p>
                {draft.description && <p className="truncate text-xs text-muted-slate">{draft.description}</p>}
              </TableCell>
              <TableCell className="max-w-[200px] truncate text-muted-slate">{getEquipment(draft)}</TableCell>
              <TableCell className="text-muted-slate">{getCategory(draft)}</TableCell>
              <TableCell className="whitespace-nowrap text-xs text-muted-slate">{formatDate(draft.last_saved_at)}</TableCell>
              <TableCell>
                <div className="flex items-center justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => onContinue(draft)} icon={<Edit3 className="h-4 w-4" />}>
                    Continue
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => setDraftToDelete(draft)} icon={<Trash2 className="h-4 w-4" />}>
                    Delete
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {draftToDelete && (
        <ConfirmationModal
          isOpen
          onClose={() => setDraftToDelete(null)}
          title="Delete this draft?"
          description={`"${draftToDelete.title}" will be deleted. This cannot be undone.`}
          confirmLabel="Delete Draft"
          onConfirm={() => {
            onDelete(draftToDelete);
            setDraftToDelete(null);
          }}
        />
      )}
    </div>
  );
}
