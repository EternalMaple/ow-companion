import React from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'amber' | 'ghost' | 'danger' | 'outline';
  size?: 'xs' | 'sm' | 'md' | 'icon';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'sm', type = 'button', ...props }, ref) => {
    const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
      default: 'bg-zinc-900 text-zinc-100 border border-zinc-800 hover:bg-zinc-800 hover:border-zinc-700',
      outline: 'bg-transparent text-zinc-200 border border-zinc-800 hover:bg-zinc-900 hover:text-zinc-50',
      primary: 'bg-zinc-50 text-zinc-950 border border-zinc-50 hover:bg-zinc-200 font-semibold',
      amber: 'bg-amber-500 text-zinc-950 border border-amber-500 hover:bg-amber-400 font-semibold',
      ghost: 'bg-transparent text-zinc-400 border border-transparent hover:bg-zinc-800/80 hover:text-zinc-100',
      danger: 'bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 hover:text-rose-200',
    };
    const sizes: Record<NonNullable<ButtonProps['size']>, string> = {
      xs: 'h-6 px-2 text-[11px] rounded-md gap-1',
      sm: 'h-8 px-2.5 text-xs rounded-md gap-1.5',
      md: 'h-9 px-3.5 text-xs rounded-md gap-2',
      icon: 'h-8 w-8 p-0 rounded-md justify-center',
    };
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center whitespace-nowrap font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-500/70',
          variants[variant],
          sizes[size],
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'amber' | 'win' | 'loss' | 'draw' | 'info' | 'outline';
}

export function Badge({ className, variant = 'default', ...props }: BadgeProps) {
  const styles: Record<NonNullable<BadgeProps['variant']>, string> = {
    default: 'bg-zinc-800/90 text-zinc-300 border-zinc-700/80',
    outline: 'bg-transparent text-zinc-400 border-zinc-800',
    amber: 'bg-amber-500/12 text-amber-300 border-amber-500/30',
    win: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/30',
    loss: 'bg-rose-500/12 text-rose-300 border-rose-500/30',
    draw: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/50',
    info: 'bg-sky-500/12 text-sky-300 border-sky-500/30',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium border leading-tight whitespace-nowrap',
        styles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-lg border border-zinc-800/90 bg-zinc-900/60', className)}
      {...props}
    />
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'h-8 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/70 focus:ring-1 focus:ring-amber-500/40 disabled:opacity-50',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'h-8 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-500/70 focus:ring-1 focus:ring-amber-500/40 disabled:opacity-50 cursor-pointer',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

export function Progress({ value, className, barClassName }: { value: number; className?: string; barClassName?: string }) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div className={cn('h-2 w-full overflow-hidden rounded-full bg-zinc-800', className)}>
      <div
        className={cn('h-full rounded-full bg-amber-500 transition-[width] duration-200', barClassName)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  badge?: React.ReactNode;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (next: T) => void;
  options: SegmentedOption<T>[];
  className?: string;
}) {
  return (
    <div className={cn('inline-flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5 gap-0.5', className)}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
              active ? 'bg-zinc-800 text-zinc-50 shadow-xs' : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            {opt.label}
            {opt.badge !== undefined && (
              <span className={cn('text-[10px] px-1 rounded tabular-nums', active ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-900 text-zinc-500')}>
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
