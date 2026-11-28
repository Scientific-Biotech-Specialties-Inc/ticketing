import React from 'react';
import { Building2, Check, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';

/**
 * Branch scope picker. `value` is an array of branch ids (empty = all branches) so a multi select can be
 * added later; selecting an item replaces the selection for now.
 */
export default function BranchScopeSelect({ branches = [], value = [], onChange, loading = false }) {
  const selectedId = value[0] ?? null;
  const selected = selectedId ? branches.find((b) => String(b.id) === String(selectedId)) : null;
  const allLabel = loading ? 'All Branches' : `All Branches (${branches.length})`;
  const triggerLabel = selected ? selected.name : selectedId ? selectedId : allLabel;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="text-xs gap-2 font-medium cursor-pointer min-w-0 max-w-full"
          aria-label={`Branch scope: ${triggerLabel}`}
        >
          <Building2 className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64 p-1 max-h-80 overflow-y-auto">
        <DropdownMenuItem onClick={() => onChange([])} className="cursor-pointer gap-2 py-2 text-xs">
          <Check className={selectedId ? 'w-3.5 h-3.5 invisible' : 'w-3.5 h-3.5 text-accent'} />
          <span className="font-semibold">All Branches</span>
        </DropdownMenuItem>
        {branches.length > 0 && <DropdownMenuSeparator />}
        {branches.map((b) => {
          const isSelected = String(b.id) === String(selectedId);
          return (
            <DropdownMenuItem
              key={b.id}
              onClick={() => onChange([String(b.id)])}
              className="cursor-pointer gap-2 py-2 text-xs"
            >
              <Check className={isSelected ? 'w-3.5 h-3.5 text-accent' : 'w-3.5 h-3.5 invisible'} />
              <span className="flex flex-col min-w-0">
                <span className="font-medium text-foreground truncate">{b.name}</span>
                {(b.code || b.region) && (
                  <span className="text-[10px] text-muted-foreground truncate">
                    {[b.code, b.region].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
