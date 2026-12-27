"use client";

import ErrorBoundaryView from "@/components/ErrorBoundaryView";

export default function AppError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorBoundaryView title="Esta área tropeçou ao abrir" reset={reset} />;
}
