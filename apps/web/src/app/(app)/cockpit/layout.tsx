"use client";

import { useCallback, useState } from "react";
import { CockpitComputerSessionsPanel } from "@/components/CockpitComputerSessionsPanel";
import { CockpitWorkerQueuePanel } from "@/components/CockpitWorkerQueuePanel";
import { ToastContainer, type ToastMessage, type ToastType } from "@/components/Toast";

/**
 * Cockpit layout — injects the durable worker queue panel and the M2 computer
 * sessions panel above the page body. Panel toasts are local to this layout.
 */
export default function CockpitLayout({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => [...prev, { id: crypto.randomUUID(), message, type, title }]);
  }, []);
  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <>
      <div className="mx-auto max-w-4xl w-full min-w-0 px-3 pt-4 space-y-4 sm:px-4 sm:pt-6">
        <CockpitWorkerQueuePanel onNotify={addToast} />
        <CockpitComputerSessionsPanel />
      </div>
      {children}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
