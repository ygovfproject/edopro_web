import type { Metadata, Viewport } from "next";
import { AppRouterCacheProvider } from "@mui/material-nextjs/v15-appRouter";
import ThemeRegistry from "@/components/ThemeRegistry";
import ClientOnly from "@/components/ClientOnly";

export const metadata: Metadata = {
  title: "EDOPro Web",
  description: "Play EDOPro online duels in the browser",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#161616",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Browser extensions often add attributes to <html> / <body>; that isn't an error.
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <AppRouterCacheProvider>
          <ThemeRegistry>
            {/* Development: rendered in the browser only (no SSR, no hydration mismatches). */}
            <ClientOnly>{children}</ClientOnly>
          </ThemeRegistry>
        </AppRouterCacheProvider>
      </body>
    </html>
  );
}
