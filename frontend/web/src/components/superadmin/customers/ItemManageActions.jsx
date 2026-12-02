import React, { useState } from 'react';
import { Pencil, Trash2, Lock } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ConfirmationModal } from '@/components/ui/confirmation-modal';
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { useToast } from '@/context/ToastContext';
import { deleteItem } from '@/services/superadminCustomerService';
import { isManualItem, itemSourceNote } from '@/utils/contractStatus';
import EditItemModal from './EditItemModal';

/**
 * Edit and Delete for a hand made item, or the "managed by" note for any other source. Used by
 * the hospital Equipment tab rows and the All Items detail dialog. The server enforces the same
 * rules; these controls only save a round trip.
 *
 * `compact` renders icon buttons for table rows; otherwise labelled buttons.
 */
export default function ItemManageActions({ item, branches = [], onChanged, onDeleted, compact = false }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!item) return null;

  if (!isManualItem(item)) {
    return (
      <span className="inline-flex items-center gap-2 text-xs text-muted-slate" data-testid="item-read-only-note">
        <Lock className="w-3 h-3" />
        {itemSourceNote(item.source)}
      </span>
    );
  }

  const ticketCount = Number(item.ticket_count || 0);
  const canDelete = ticketCount === 0;
  const deleteBlockedText = `Has ${ticketCount} ticket${ticketCount === 1 ? '' : 's'}, can't be deleted`;

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await deleteItem(item.machine_id);
      toast.success(`Deleted ${item.item_name}.`, 'ITEM DELETED');
      setConfirmingDelete(false);
      onDeleted?.(item);
      onChanged?.();
    } catch (err) {
      const data = err?.response?.data || {};
      if (data.code === 'item_has_tickets') {
        const n = Number(data.ticket_count || 0);
        toast.error(`Has ${n} ticket${n === 1 ? '' : 's'}, can't be deleted.`, 'DELETE BLOCKED');
      } else {
        toast.error(data.message || 'The item could not be deleted. Please try again.', 'DELETE FAILED');
      }
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const deleteButton = (
    <Button
      type="button"
      variant={compact ? 'ghost' : 'outline'}
      size="sm"
      onClick={() => setConfirmingDelete(true)}
      disabled={!canDelete}
      aria-label={`Delete ${item.item_name}`}
      className={compact ? 'h-8 w-8 p-0 text-slate-500 hover:text-rose-600 hover:bg-rose-50' : 'gap-2 text-rose-600 hover:bg-rose-50 hover:text-rose-700'}
    >
      <Trash2 className="w-4 h-4" />
      {!compact && 'Delete'}
    </Button>
  );

  return (
    <>
      <span className="inline-flex items-center gap-2">
        <Button
          type="button"
          variant={compact ? 'ghost' : 'outline'}
          size="sm"
          onClick={() => setEditing(true)}
          aria-label={`Edit ${item.item_name}`}
          className={compact ? 'h-8 w-8 p-0 text-slate-500 hover:text-accent hover:bg-blue-50' : 'gap-2'}
        >
          <Pencil className="w-4 h-4" />
          {!compact && 'Edit'}
        </Button>

        {canDelete ? (
          deleteButton
        ) : (
          <TooltipProvider delayDuration={150}>
            <Tooltip>
              {/* A disabled button gets no pointer events, so the wrapper carries the tooltip. */}
              <TooltipTrigger asChild>
                <span tabIndex={0} aria-label={deleteBlockedText} title={deleteBlockedText} className="inline-flex">
                  {deleteButton}
                </span>
              </TooltipTrigger>
              <TooltipContent>{deleteBlockedText}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </span>

      <EditItemModal
        item={item}
        isOpen={editing}
        onClose={() => setEditing(false)}
        onSaved={() => onChanged?.()}
        branches={branches}
      />

      <ConfirmationModal
        isOpen={confirmingDelete}
        onClose={() => !deleting && setConfirmingDelete(false)}
        onConfirm={confirmDelete}
        title={`Delete ${item.item_name}?`}
        description={item.contract_id
          ? `This removes ${item.item_name} for good. Its manual contract is removed too if no other item uses it.`
          : `This removes ${item.item_name} for good.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="destructive"
        loading={deleting}
      />
    </>
  );
}
