"use client";

import type { DragEvent } from "react";
import { Box } from "@mui/material";
import type { Section } from "@/lib/data/deckedit";

/** Drag-and-drop payload type for cards in the deck editor. */
export const DRAG_TYPE = "application/x-edopro-card";

/** A card being dragged: from the search results, or from a place in the deck. */
export type DragData = { code: number; from: "search" } | { code: number; from: Section; index: number };

export function readDrag(e: DragEvent): DragData | null {
  try {
    const d = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
    if (typeof d?.code !== "number") return null;
    if (d.from === "search") return { code: d.code, from: "search" };
    if ((d.from === "main" || d.from === "extra" || d.from === "side") && Number.isInteger(d.index)) return d;
  } catch {
    /* not ours */
  }
  return null;
}

/** EDOPro's banlist marks: forbidden (red, crossed), limited "1", semi-limited "2". */
export function LimitBadge({ limit, size = 16 }: { limit: number; size?: number }) {
  if (limit >= 3) return null;
  const color = limit === 0 ? "#e53935" : limit === 1 ? "#fb8c00" : "#fdd835";
  return (
    <Box
      aria-label={limit === 0 ? "Forbidden" : limit === 1 ? "Limited" : "Semi-Limited"}
      sx={{
        position: "absolute",
        top: -3,
        left: -3,
        width: size,
        height: size,
        borderRadius: "50%",
        bgcolor: "#111",
        border: `2px solid ${color}`,
        color,
        display: "grid",
        placeItems: "center",
        fontSize: size * 0.62,
        fontWeight: 900,
        lineHeight: 1,
        pointerEvents: "none",
        zIndex: 1,
        overflow: "hidden",
        "&::after":
          limit === 0
            ? { content: '""', position: "absolute", width: "130%", height: 2, bgcolor: color, transform: "rotate(-45deg)" }
            : undefined,
      }}
    >
      {limit > 0 ? limit : ""}
    </Box>
  );
}
