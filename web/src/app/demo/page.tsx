"use client";

import dynamic from "next/dynamic";
import { notFound } from "next/navigation";

// Development only: in a production build the demo isn't even bundled (the condition is
// fixed at build time) and /demo is "page not found".
const DemoPage = process.env.NODE_ENV === "development" ? dynamic(() => import("@/components/demo/DemoPage"), { ssr: false }) : null;

/** /demo: a field with no server, to try the summon animations. Not linked anywhere. */
export default function Page() {
  if (!DemoPage) notFound();
  return <DemoPage />;
}
