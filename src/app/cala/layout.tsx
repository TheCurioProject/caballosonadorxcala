import type { ReactNode } from "react";
import { CalaDocument } from "@/components/CalaDocument";

export default function CalaRootLayout({ children }: { children: ReactNode }) {
  return <CalaDocument lang="es">{children}</CalaDocument>;
}
