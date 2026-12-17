import { useRef, type MouseEvent, type TouchEvent } from "react";
import { fresh } from "./data";
import { useApp } from "./ui";

type Point = { clientX: number; clientY: number };
type Slot = { start: number; end: number };
type Locate = (cell: HTMLElement, point: Point) => Slot | undefined;

// Native double click on desktop; touch browsers don't consistently emit dblclick.
export function useCalendarCreate() {
  const { open } = useApp();
  const tap = useRef<{
    start: number;
    at: number;
    x: number;
    y: number;
  } | null>(null);
  const down = useRef<Point | null>(null);
  function create(slot: Slot) {
    if (slot.end > slot.start && !document.querySelector("dialog[open]"))
      open("event", fresh("event", { ...slot, title: "", offset: 15 }));
  }
  return (locate: Locate) => ({
    onDoubleClick(e: MouseEvent<HTMLElement>) {
      if (e.button !== 0 || e.defaultPrevented) return;
      const slot = locate(e.currentTarget, e);
      if (slot) create(slot);
    },
    onTouchStart(e: TouchEvent<HTMLElement>) {
      down.current = e.touches.length === 1 ? e.touches[0] : null;
      if (!down.current) tap.current = null;
    },
    onTouchCancel() {
      down.current = tap.current = null;
    },
    onTouchEnd(e: TouchEvent<HTMLElement>) {
      const touch = e.changedTouches[0];
      const origin = down.current;
      const prev = tap.current;
      down.current = tap.current = null;
      if (
        !touch ||
        !origin ||
        e.touches.length ||
        Math.hypot(
          origin.clientX - touch.clientX,
          origin.clientY - touch.clientY,
        ) > 10
      )
        return;
      const slot = locate(e.currentTarget, touch);
      if (!slot) return;
      const { clientX: x, clientY: y } = touch;
      if (
        prev &&
        prev.start === slot.start &&
        e.timeStamp - prev.at < 350 &&
        Math.hypot(x - prev.x, y - prev.y) < 20
      ) {
        create(slot);
      } else tap.current = { start: slot.start, at: e.timeStamp, x, y };
    },
  });
}
