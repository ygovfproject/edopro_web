"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * In development (`npm run dev`) the page is rendered in the browser only: nothing is
 * server-rendered, so there is nothing to hydrate and no hydration-mismatch warnings.
 * Production builds (`npm run build`, the static export) render as before.
 */
export default function ClientOnly({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (process.env.NODE_ENV === "development" && !mounted) return null;
  return <>{children}</>;
}
