"use client";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { watchFields } from "@/cala/lib/field-formatter";
import { LocaleProvider, type Locale } from "@/cala/lib/i18n";
import { PwaProvider } from "@/cala/features/pwa/provider";
import { WorkspaceApp } from "@/cala/features/workspace/app";
import { CalaLoadingLayer } from "@/cala/components/ui/loading-layer";
export function SiteAdmin({
  children,
  locale,
}: {
  children: ReactNode;
  locale?: Locale;
}) {
  useEffect(() => watchFields(), []);
  const section = usePathname().split("/")[2] || "inicio";
  const legacy = [
    "content",
    "experiencias",
    "atv-tours",
    "cupones",
    "retiros",
    "during-your-stay",
    "servicios-comida",
    "tours-bookings",
    "settings",
    "alojamientos",
  ].includes(section);
  return (
    <LocaleProvider initialLocale={locale}>
      <PwaProvider>
        <CalaLoadingLayer />
        <WorkspaceApp section={section === "login" ? "inicio" : section}>
          {legacy ? children : undefined}
        </WorkspaceApp>
      </PwaProvider>
    </LocaleProvider>
  );
}
