import { isLanguage } from "../../../contracts/locale";
import { UnavailablePage } from "../../../presentation/global/state-frame";

export const metadata = { robots: { index: false, follow: false } };

export default async function LocalizedNotFound({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return <UnavailablePage language={isLanguage(locale) ? locale : "en"} />;
}
