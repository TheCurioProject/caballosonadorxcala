import { Syne, Cormorant } from "next/font/google";

const syne = Syne({
  subsets: ["latin", "latin-ext"],
  variable: "--font-syne",
  display: "swap",
});

const cormorant = Cormorant({
  subsets: ["latin", "latin-ext"],
  weight: ["300", "400", "500", "600", "700"],
  style: ["normal", "italic"],
  variable: "--font-cormorant",
  display: "swap",
});

/** Font CSS variables shared by the public site and CALA root layouts. */
export const fontVariables = `${syne.variable} ${cormorant.variable}`;
