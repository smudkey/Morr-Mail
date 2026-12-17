import { useEffect, useRef, useState } from "react";
import { prefix } from "./data";
import { useApp } from "./ui";

const key = prefix + "orb-position";
type Point = { x: number; y: number };
function clamp(p: Point, size: number) {
  return {
    x: Math.min(innerWidth - size - 12, Math.max(12, p.x)),
    y: Math.min(innerHeight - size - 12, Math.max(12, p.y)),
  };
}
export function AssistantOrb() {
  const { open } = useApp();
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, move] = useState<Point | undefined>(() => {
    try {
      const p = JSON.parse(localStorage.getItem(key) || "null");
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return p;
    } catch {}
  });
  const drag = useRef<{ start: Point; origin: Point; moved: boolean } | null>(
    null,
  );
  function place(p: Point, save = false) {
    const next = clamp(p, ref.current!.offsetWidth);
    move(next);
    if (save)
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {}
  }
  useEffect(() => {
    const resize = () => move((p) => p && clamp(p, ref.current!.offsetWidth));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return (
    <button
      className="assistantOrb"
      title="打开助手 · 可拖动或用方向键移动"
      aria-label="打开助手"
      ref={ref}
      style={pos && { left: pos.x, top: pos.y }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const { left: x, top: y } = e.currentTarget.getBoundingClientRect();
        drag.current = {
          start: { x: e.clientX, y: e.clientY },
          origin: { x, y },
          moved: false,
        };
      }}
      onPointerMove={(e) => {
        const item = drag.current;
        if (!item || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const x = e.clientX - item.start.x,
          y = e.clientY - item.start.y;
        if (!item.moved && Math.hypot(x, y) < 7) return;
        item.moved = true;
        place({ x: item.origin.x + x, y: item.origin.y + y });
      }}
      onPointerUp={(e) => {
        const item = drag.current;
        if (item?.moved)
          place(
            {
              x: item.origin.x + e.clientX - item.start.x,
              y: item.origin.y + e.clientY - item.start.y,
            },
            true,
          );
      }}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={(e) => {
        const { left: x, top: y } = e.currentTarget.getBoundingClientRect();
        const byKey: Record<string, Point> = {
          ArrowLeft: { x: x - 16, y },
          ArrowRight: { x: x + 16, y },
          ArrowUp: { x, y: y - 16 },
          ArrowDown: { x, y: y + 16 },
        };
        if (byKey[e.key]) {
          e.preventDefault();
          place(byKey[e.key], true);
        }
      }}
      onClick={(e) => {
        if (!e.detail || !drag.current?.moved) open("assistant");
        drag.current = null;
      }}
    >
      <img src="/orb.webp" alt="" draggable={false} />
    </button>
  );
}
