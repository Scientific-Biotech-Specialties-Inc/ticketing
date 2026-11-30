import * as React from 'react';
import { cn } from '@/lib/utils';
import { getPriorityBadgeProps } from '@/utils/priorityColor';

const sizeClasses = {
  default: 'h-6 px-3 text-xs',
  sm: 'h-5 px-2 text-[11px]',
  lg: 'h-7 px-3.5 text-xs',
};

/**
 * Renders a ticket priority pill using the SuperAdmin-configured priority color
 * (supporting solid/custom hex colors, pastel Tailwind presets, or name fallbacks).
 */
export function PriorityBadge({
  priority,
  color = null,
  size = 'default',
  className,
  children,
  ...props
}) {
  const label = children ?? priority;
  const { className: colorClass, style } = getPriorityBadgeProps(priority, color);

  return (
    <span
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-full font-semibold select-none font-sans transition-colors leading-none whitespace-nowrap shrink-0',
        sizeClasses[size] || sizeClasses.default,
        colorClass,
        className
      )}
      style={style}
      {...props}
    >
      {label}
    </span>
  );
}

export default PriorityBadge;
