import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';

type ToastTone = 'default' | 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });

let nextToastId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const toast = useCallback((message: string, tone: ToastTone = 'default') => {
    const id = nextToastId++;
    setItems((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, 3400);
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 pointer-events-none max-w-sm">
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              'pointer-events-auto flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md',
              item.tone === 'success' && 'border-emerald-500/30 bg-zinc-950/95 text-emerald-200',
              item.tone === 'error' && 'border-rose-500/35 bg-zinc-950/95 text-rose-200',
              item.tone === 'info' && 'border-sky-500/30 bg-zinc-950/95 text-sky-200',
              item.tone === 'default' && 'border-zinc-700/90 bg-zinc-950/95 text-zinc-100',
            )}
          >
            {item.tone === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
            {item.tone === 'error' && <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />}
            {item.tone !== 'success' && item.tone !== 'error' && <Info className="h-4 w-4 text-amber-400 shrink-0" />}
            <span className="leading-snug flex-1 break-words">{item.message}</span>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="text-zinc-500 hover:text-zinc-200 cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
