import React, { useEffect, useState } from 'react';
import { Tag, AlertCircle } from 'lucide-react';
import { FormModal } from '@/components/ui/form-modal';
import { Switch } from '@/components/ui/switch';

/**
 * Add / Edit ticket category, used by the Ticket Categories tab.
 *
 * "Visible in" decides which branches can use the category: All branches (no visibility rows on
 * the server), or a checked subset of active branches (at least one). System default categories
 * are always visible to every branch, so the control is disabled for them.
 *
 * onSave receives { name, branchIds } where an empty branchIds means all branches.
 */
export default function CategoryFormModal({
  isOpen,
  isNew = true,
  title,
  subtitle,
  initialName = '',
  initialBranchIds = [],
  isSystemDefault = false,
  branches = [],
  saving = false,
  error = '',
  onCancel,
  onSave,
}) {
  const [name, setName] = useState(initialName);
  const [allBranches, setAllBranches] = useState(initialBranchIds.length === 0);
  const [checked, setChecked] = useState(initialBranchIds);
  const [localError, setLocalError] = useState('');

  // Reset the form each time it opens, so the next open starts from its own initial values.
  useEffect(() => {
    if (!isOpen) return;
    setName(initialName);
    setAllBranches(initialBranchIds.length === 0);
    setChecked(initialBranchIds);
    setLocalError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const toggleBranch = (id) => {
    setLocalError('');
    setChecked((prev) => (prev.includes(id) ? prev.filter((b) => b !== id) : [...prev, id]));
  };

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalError('Please enter a category name.');
      return;
    }
    if (!isSystemDefault && !allBranches && checked.length === 0) {
      setLocalError('Pick at least one branch, or turn on All branches.');
      return;
    }
    onSave?.({ name: trimmed, branchIds: isSystemDefault || allBranches ? [] : checked });
  };

  const shownError = localError || error;

  return (
    <FormModal
      isOpen={isOpen}
      onClose={onCancel}
      onSubmit={handleSubmit}
      title={title || (isNew ? 'Add Ticket Category' : 'Edit Ticket Category')}
      subtitle={subtitle}
      icon={Tag}
      confirmLabel={isNew ? 'Create Category' : 'Save Changes'}
      loading={saving}
      maxWidth="max-w-lg"
    >
      <div className="flex flex-col gap-6 py-2">
        {shownError && (
          <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-2 text-xs text-red-700">
            <AlertCircle size={16} className="shrink-0 text-red-600" />
            <span>{shownError}</span>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <label htmlFor="category-form-name" className="text-sm font-semibold text-dark-slate">
            Category Name <span className="text-red-500">*</span>
          </label>
          <input
            id="category-form-name"
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setLocalError(''); }}
            placeholder="e.g. Network"
            maxLength={100}
            autoFocus
            className="w-full rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm text-dark-slate outline-none focus:border-accent focus:ring-2 focus:ring-accent"
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-dark-slate">Visible in</span>
          {isSystemDefault ? (
            <p className="rounded-xl border border-gray-200 bg-page px-4 py-2 text-sm text-muted-slate" data-testid="category-visible-system">
              Always all branches
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-gray-200 px-4 py-2">
                <span className="text-sm text-dark-slate">All branches</span>
                <Switch
                  checked={allBranches}
                  onCheckedChange={(on) => { setAllBranches(on); setLocalError(''); }}
                  label="All branches"
                  data-testid="category-all-branches"
                />
              </div>
              {!allBranches && (
                <div className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-xl border border-gray-200 p-2" data-testid="category-branch-list">
                  {branches.length === 0 && (
                    <p className="px-2 text-xs text-muted-slate">No active branches found.</p>
                  )}
                  {branches.map((b) => (
                    <label key={b.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-dark-slate hover:bg-page">
                      <input
                        type="checkbox"
                        checked={checked.includes(b.id)}
                        onChange={() => toggleBranch(b.id)}
                        className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-accent"
                      />
                      <span>{b.name}</span>
                      {b.code && <span className="text-xs text-muted-slate">({b.code})</span>}
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </FormModal>
  );
}
