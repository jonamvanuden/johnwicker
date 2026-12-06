import type { Slot } from "../lib/manifest/schema";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Slot rectangles (in pixels) for each registered layout. */
export function slotRect(layout: string, slot: Slot, width: number, height: number, marginPct: number): Rect {
  const full: Rect = { left: 0, top: 0, width, height };
  const m = (marginPct / 100) * width;
  const gap = Math.round(width * 0.006);
  switch (layout) {
    case "split_screen":
      if (slot === "left") return { left: 0, top: 0, width: width / 2 - gap / 2, height };
      if (slot === "right") return { left: width / 2 + gap / 2, top: 0, width: width / 2 - gap / 2, height };
      return full;
    case "picture_in_picture":
      if (slot === "inset") {
        const w = width * 0.32;
        const h = (w * 9) / 16;
        return { left: width - w - m, top: height - h - m, width: w, height: h };
      }
      return full;
    case "image_collage": {
      const cells: Partial<Record<Slot, Rect>> = {
        collage_1: { left: 0, top: 0, width: width / 2 - gap / 2, height: height / 2 - gap / 2 },
        collage_2: { left: width / 2 + gap / 2, top: 0, width: width / 2 - gap / 2, height: height / 2 - gap / 2 },
        collage_3: { left: 0, top: height / 2 + gap / 2, width: width / 2 - gap / 2, height: height / 2 - gap / 2 },
        collage_4: { left: width / 2 + gap / 2, top: height / 2 + gap / 2, width: width / 2 - gap / 2, height: height / 2 - gap / 2 },
      };
      return cells[slot] ?? full;
    }
    case "image_with_text":
      if (slot === "main") return { left: 0, top: 0, width: width * 0.58, height };
      return full;
    default:
      return full;
  }
}

/** Area available for text, respecting safe margins and the layout. */
export function textArea(layout: string, width: number, height: number, marginPct: number): Rect {
  const mx = (marginPct / 100) * width;
  const my = (marginPct / 100) * height;
  if (layout === "image_with_text") return { left: width * 0.58 + mx, top: my, width: width * 0.42 - mx * 2, height: height - my * 2 };
  return { left: mx, top: my, width: width - mx * 2, height: height - my * 2 };
}
