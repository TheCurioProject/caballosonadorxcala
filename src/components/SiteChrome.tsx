"use client";
import type { ReactNode } from "react";
import Navigation from "@/components/Navigation";
import { BookingProvider } from "@/context/BookingContext";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { CookieConsent } from "@/components/ui/CookieConsent";
import { DictionaryProvider } from "@/i18n/DictionaryContext";
import type { getDictionary } from "@/i18n/dictionaries";

/** Public-site chrome (navigation, booking state, cookie banner). CALA has its own root layout. */
export function SiteChrome({
  children,
  dict,
}: {
  children: ReactNode;
  dict: Awaited<ReturnType<typeof getDictionary>>;
}) {
  return (
    <DictionaryProvider dict={dict}>
      <BookingProvider>
        <LoadingScreen />
        <Navigation />
        <main className="min-h-screen">{children}</main>
        <CookieConsent />
      </BookingProvider>
    </DictionaryProvider>
  );
}
