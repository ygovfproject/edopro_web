"use client";

import type { ReactNode } from "react";
import { Box, Container, Link, Typography } from "@mui/material";
import { LEGAL } from "@/lib/legal";

/** A plain, readable page for the privacy policy and terms. */
export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box sx={{ minHeight: "100vh", bgcolor: "background.default", py: { xs: 3, sm: 6 } }}>
      <Container maxWidth="md" sx={{ px: { xs: 2, sm: 3 } }}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 800 }}>
          {title}
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 0.5, mb: 3 }}>
          EDOPro Web · last updated {LEGAL.updated}
        </Typography>
        <Box
          sx={{
            "& h2": { typography: "h6", fontWeight: 700, mt: 4, mb: 1 },
            "& p, & li": { typography: "body1", color: "text.primary", lineHeight: 1.65 },
            "& p": { my: 1.25 },
            "& ul": { pl: 3, my: 1 },
            "& li": { mb: 0.5 },
          }}
        >
          {children}
        </Box>
      </Container>
    </Box>
  );
}

/** An outside link that opens in a new tab. */
export function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </Link>
  );
}
