"use client";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ASSISTANT_EVENT } from "./open";

/** The window is only downloaded the first time someone opens it. */
const AssistantSheet = dynamic(() => import("./sheet").then((m) => m.AssistantSheet), { ssr: false });

/** Lighter motion where the device asks for it: data saver, little memory, few cores. */
function liteDevice() {
  const n = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };
  return Boolean(n.connection?.saveData || (n.deviceMemory ?? 8) <= 2 || (n.hardwareConcurrency ?? 8) <= 2);
}

export function AssistantHost({ section }: { section: string }) {
  const [open, setOpen] = useState<{ question?: string; at: number } | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      if (liteDevice()) document.documentElement.dataset.aiLite = "";
      setOpen({ question: (event as CustomEvent<{ question?: string }>).detail?.question, at: Date.now() });
    };
    window.addEventListener(ASSISTANT_EVENT, show);
    return () => window.removeEventListener(ASSISTANT_EVENT, show);
  }, []);
  if (!open) return null;
  return <AssistantSheet key={open.at} section={section} initialQuestion={open.question} onClose={() => setOpen(null)} />;
}
