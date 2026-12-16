/**
 * @file claude provider plugin — state factory (the teamclaude gate slot).
 */
import type { State } from "./types";

/**
 * Creates the initial plugin state: no gate. `onInit` fills it when
 * `config.teamclaude` is set.
 *
 * @returns Initial claude state.
 * @example
 * ```ts
 * createClaudeState().gate; // null
 * ```
 */
export function createClaudeState(): State {
  // eslint-disable-next-line unicorn/no-null -- State.gate is `TeamclaudeGate | null`; null means mode off
  return { gate: null };
}
