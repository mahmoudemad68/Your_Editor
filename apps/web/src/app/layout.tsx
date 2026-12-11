import { Inter, JetBrains_Mono, Noto_Sans_Arabic } from "next/font/google";
import type { CSSProperties, ReactNode } from "react";
import { PREFERENCES_BOOT_SCRIPT } from "../presentation/preferences";
import { composeSansStack } from "../presentation/ui/font-stack";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });
const arabic = Noto_Sans_Arabic({
  subsets: ["arabic"],
  display: "swap",
  variable: "--font-noto-arabic",
  preload: false,
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jetbrains-mono",
  preload: false,
});

export const metadata = {
  title: "EditAgent",
  description: "Project dashboard for EditAgent",
};

/**
 * Dark English LTR is the default. A theme or language chosen on this device is applied by a
 * tiny inline script before first paint, which is why `<html>` attributes may differ from the
 * server HTML (suppressHydrationWarning covers only those attributes).
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      dir="ltr"
      data-theme="dark"
      suppressHydrationWarning
      className={`${inter.variable} ${arabic.variable} ${mono.variable}`}
      style={
        {
          "--font-ui-sans": composeSansStack(inter.style.fontFamily, arabic.style.fontFamily),
        } as CSSProperties
      }
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREFERENCES_BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
