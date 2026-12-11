import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { MotionProvider } from "@/lib/ui/motion";
import { THEME_SCRIPT, ThemeSync } from "@/lib/ui/theme";
import "./globals.css";

// One sans family for the interface, one serif for editorial accents, one mono for keys and codes.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap", preload: false });
const instrument = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"],
  variable: "--font-instrument", display: "swap" });

export const metadata = {
  title: { default: "Whispr — messages sealed before they leave", template: "%s · Whispr" },
  description: "Whispr is an open-source, end-to-end encrypted messenger that keeps your history on your own devices. In active development.",
};

export const viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f3ee" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1411" },
  ],
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${instrument.variable}`} suppressHydrationWarning>
      <head>
        {/* A static string from lib/ui/theme.js, never user input: sets the theme before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body suppressHydrationWarning>
        <ThemeSync />
        <MotionProvider>{children}</MotionProvider>
      </body>
    </html>
  );
}
