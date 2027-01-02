import type { Note } from '../../common/locale';
import type { AgentSpec, Phase, SessionView } from '../../common/model';

/** The slice of a live session a tracker is allowed to touch. */
export interface SessionPort {
  readonly view: SessionView;
  readonly spec: AgentSpec;
  /** Small persisted scratch space owned by the tracker. */
  memo: Record<string, string>;
  /**
   * Announce the session's phase.
   * @param note   undefined keeps the current note, null clears it
   * @param repeat announce even when nothing appears to have changed
   */
  report(phase: Phase, note?: Note | null, repeat?: boolean): void;
  /** Persist `view.resumeToken` and `memo`. */
  save(): void;
  /** The title of another running session in which the Codex conversation `thread` is open, if any. */
  holderOf(thread: string): string | null;
  /** Path of this session's Claude hook settings file (written on demand). */
  hookConfig(): string;
}

/**
 * Works out what an agent is doing. One instance lives as long as a session's agent definition;
 * a restart builds a new one. Subclasses override only what their detection method needs.
 */
export abstract class Tracker {
  constructor(protected readonly port: SessionPort) {}

  /** Can the previous conversation be picked up again? */
  resumable(): boolean {
    return false;
  }

  /** Arguments this tracker needs on the command line, placed between the agent's own and the user's. */
  launchArgs(_resume: boolean): string[] {
    return [];
  }

  /** The process has just been started. */
  started(): void {}
  output(_chunk: string): void {}
  typed(_data: string): void {}
  resized(): void {}
  hookEvent(_event: any): void {}

  /** A resume attempt died at once: forget the old conversation so the next start is a fresh one. */
  resumeRejected(): void {}

  stop(): void {}
}
