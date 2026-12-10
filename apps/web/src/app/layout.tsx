import { Inter, JetBrains_Mono, Noto_Sans_Arabic } from "next/font/google";
import type { CSSProperties, ReactNode } from "react";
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

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="dark"
      className={`${inter.variable} ${arabic.variable} ${mono.variable}`}
      style={
        {
          "--font-ui-sans": composeSansStack(inter.style.fontFamily, arabic.style.fontFamily),
        } as CSSProperties
      }
    >
      <body>{children}</body>
    </html>
  );
}
