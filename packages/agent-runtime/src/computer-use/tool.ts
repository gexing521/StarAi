import { Type } from "typebox";

/**
 * The agent-facing `Computer` schema (ADR 0342 §2).
 *
 * It takes an instruction and nothing else: no window, no element, no
 * coordinate. The target comes from the grant the user minted, and addressing
 * is the inner loop's job, so there is no argument here through which the
 * conversation model could choose what gets operated.
 */
export const computerUseParameters = {
  instruction: Type.String({
    minLength: 1,
    maxLength: 4000,
    description:
      "One concrete task to carry out in the granted application window, in plain language.",
  }),
  maxSteps: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "Optional upper bound on actions for this call. Omit for unlimited steps.",
    }),
  ),
  observeOnly: Type.Optional(
    Type.Boolean({
      description: "Describe the window without acting on it.",
    }),
  ),
};

export const computerUseDescription = [
  "Operate native desktop applications on the user's computer through StarAI's hybrid accessibility + native OS OCR + vision automation engine.",
  "It can directly launch desktop shortcuts or installed apps even when covered by other windows, restore minimized windows, switch between windows, inspect open menus/popups, zoom into dense toolbars at native resolution, batch short deterministic steps, click/hover/triple-click/drag/scroll via labeled UI or OCR elements or visual coordinates, and type Chinese or Unicode text.",
  "Give a single concrete task in `instruction`; StarAI will prompt the user directly for approval or OS permission if needed before running the steps.",
  "Use `observeOnly` to read the active window without changing it.",
  "If the user declines permission or the call returns a COMPUTER_* error (such as COMPUTER_DISABLED, COMPUTER_OS_PERMISSION_MISSING, COMPUTER_TARGET_ELEVATED, or COMPUTER_STOPPED_BY_USER), report the reason clearly instead of retrying.",
  "For pure web-browsing tasks where the built-in browser tool suffices, prefer the browser tool; use Computer when the user asks to launch or operate native desktop apps or system GUIs.",
].join(" ");
