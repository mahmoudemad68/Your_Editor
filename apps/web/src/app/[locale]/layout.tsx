import { metadataCopyFor } from "../../presentation/route-metadata-copy";
import { Inter, JetBrains_Mono, Noto_Sans_Arabic } from "next/font/google";
import { notFound } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { LANGUAGES, isLanguage } from "../../contracts/locale";
import { directionFor, PREFERENCES_BOOT_SCRIPT } from "../../presentation/preferences";
import { PreferencesProvider } from "../../presentation/preferences-provider";
import { composeSansStack } from "../../presentation/ui/font-stack";
import "../globals.css";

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

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return {
    title: "EditAgent",
    description: metadataCopyFor(locale).description,
  };
}

export function generateStaticParams() {
  return LANGUAGES.map((locale) => ({ locale }));
}

export default async function RootLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLanguage(locale)) notFound();
  return (
    <html
      lang={locale}
      dir={directionFor(locale)}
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
      <body>
        <PreferencesProvider language={locale}>{children}</PreferencesProvider>
      </body>
    </html>
  );
}
