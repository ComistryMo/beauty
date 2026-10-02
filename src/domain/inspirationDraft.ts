import type { InspirationAnalysis } from "./inspiration";
import type { RoutineSpec } from "./types";

export interface InspirationDraftState {
  link: string;
  sourceCopy: string;
  screenshots: File[];
  analysis?: InspirationAnalysis;
  draftRoutine?: RoutineSpec;
  appliedRoutine?: RoutineSpec;
  confirmed: boolean;
  expanded: boolean;
  interrupted: boolean;
}

export interface InspirationDraftSession {
  getSnapshot(): InspirationDraftState;
  subscribe(listener: () => void): () => void;
  update(patch: Partial<InspirationDraftState> | ((state: InspirationDraftState) => Partial<InspirationDraftState>)): void;
}

/** Browser-memory draft only. Requests, paid-analysis consent and timers belong to the mounted editor. */
export function createInspirationDraftSession(): InspirationDraftSession {
  let snapshot: InspirationDraftState = {
    link: "", sourceCopy: "", screenshots: [], confirmed: false, expanded: false, interrupted: false
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(patch) {
      const changes = typeof patch === "function" ? patch(snapshot) : patch;
      if (Object.entries(changes).every(([key, value]) => snapshot[key as keyof InspirationDraftState] === value)) return;
      snapshot = { ...snapshot, ...changes };
      listeners.forEach((listener) => listener());
    }
  };
}

/** Text edits invalidate motion-specific copy inherited from the original template. */
export function editDraftInstruction(routine: RoutineSpec, index: number, text: string): RoutineSpec {
  const next = structuredClone(routine);
  const step = next.steps[index];
  step.instruction = text;
  step.caption = text.slice(0, 160);
  step.ttsText = `第${step.order}步，${text}`.slice(0, 240);
  step.coachMessage = "按自己的节奏完成，也可以跳过这一步。";
  step.actionCues = undefined;
  step.targetZones.forEach((zone) => { zone.visualCue = undefined; });
  return next;
}
