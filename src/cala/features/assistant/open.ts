"use client";
/** Any button of the panel opens the assistant, optionally with a question ready. */
export const ASSISTANT_EVENT = "cala-assistant-open";
export function openAssistant(question?: string) {
  window.dispatchEvent(new CustomEvent(ASSISTANT_EVENT, { detail: { question } }));
}
