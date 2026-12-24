import { createContext, useContext, useEffect } from "react";

export type TurnRetentionApi = {
  /** Hold the enclosing transcript turn mounted until the returned release callback runs. */
  retain: () => () => void;
  /** True while any child or turn action (e.g. select-message, open viewer/playback) holds the turn mounted. */
  retained: boolean;
};

export const TurnRetentionContext = createContext<TurnRetentionApi | null>(null);

/**
 * Prevent an offscreen transcript turn from recycling while a child owns
 * stateful UI (an open modal/viewer, active media playback, or a toggled view).
 */
export function useRetainTranscriptTurn(active: boolean): void {
  const api = useContext(TurnRetentionContext);
  useEffect(() => {
    if (!active || !api) return;
    return api.retain();
  }, [active, api]);
}
