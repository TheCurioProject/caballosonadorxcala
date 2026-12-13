/**
 * CALA's assistant, drawn: the cove's swirl inside a small sea that breathes
 * while it waits, rolls while it thinks and leaves a ripple when it answers.
 * Only HTML layers that move with transform and opacity (never SVG children):
 * cheap on phones, still when the person prefers less motion (assistant.css).
 *
 *   idle      breathing, slow tide
 *   thinking  a ring of light turns, faster tide, the swirl sways
 *   writing   the ring slows while the words appear
 *   done      one ripple, then idle
 *   guard     warm sand colours: a pause, a refusal, a limit
 *   off       quiet: the guide answers instead of a model
 *   still     no motion at all (menus, lists)
 */
export type AgentState = "idle" | "thinking" | "writing" | "done" | "guard" | "off" | "still";

export function AgentMark({ state = "idle", size = 40, label }: { state?: AgentState; size?: number; label?: string }) {
  return (
    <span
      className="ai-mark"
      data-state={state}
      style={{ "--ai-size": `${size}px` } as React.CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <span className="ai-mark-halo" />
      <span className="ai-mark-orb">
        <span className="ai-mark-tide" />
        <span className="ai-mark-tide ai-mark-tide-2" />
        <span className="ai-mark-glyph" />
        <span className="ai-mark-shine" />
      </span>
      <span className="ai-mark-ripple" />
    </span>
  );
}
