// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** Roving-focus keyboard contract shared by every workbench tablist. */
export function handleTabKey<T extends string>(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  values: readonly T[],
  current: T,
  select: (value: T) => void
): void {
  const currentIndex = values.indexOf(current);
  if (currentIndex < 0) return;
  let index: number | undefined;
  if (event.key === "Home") index = 0;
  else if (event.key === "End") index = values.length - 1;
  else if (event.key === "ArrowRight" || event.key === "ArrowDown") index = (currentIndex + 1) % values.length;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") index = (currentIndex - 1 + values.length) % values.length;
  if (index === undefined) return;
  event.preventDefault();
  const value = values[index];
  if (value === undefined) return;
  select(value);
  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role='tab']")[index]?.focus();
}
