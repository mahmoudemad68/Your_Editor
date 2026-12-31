import { useMessages } from "../i18n";
import type { Language } from "../preferences";

const en = {
  title: "Motion graphics",
  intro:
    "Every animated component that a video can use, with sample text. The pictures come from the composition that renders the exported video.",
  shape: "Video shape",
  portrait: "Portrait 9:16",
  landscape: "Landscape 16:9",
  sample: "Sample text",
  english: "English",
  arabic: "Arabic",
  play: "Play",
  pause: "Pause",
  picture: (name: string, texts: string) =>
    texts ? `Preview of ${name}. Text: ${texts}` : `Preview of ${name}`,
  loading: "Loading the previews…",
  failed: "The previews could not be loaded",
  failedBody: "Check your connection, then try again.",
  retry: "Try again",
  names: {
    "animated-text": "Animated text",
    callout: "Callout with an arrow",
    "callout-box": "Callout with a box",
    "keyword-pop": "Keyword",
    "lower-third": "Lower third",
    "progress-bar": "Progress bar",
    solid: "Solid color",
    title: "Title card",
    "title-animation": "Animated title",
  },
};

const ar: typeof en = {
  title: "الرسوم المتحركة",
  intro:
    "كل العناصر المتحركة التي يمكن استخدامها في الفيديو، مع نص تجريبي. الصور مأخوذة من التركيب نفسه الذي يُنتج الفيديو المُصدَّر.",
  shape: "شكل الفيديو",
  portrait: "عمودي 9:16",
  landscape: "أفقي 16:9",
  sample: "النص التجريبي",
  english: "الإنجليزية",
  arabic: "العربية",
  play: "تشغيل",
  pause: "إيقاف مؤقت",
  picture: (name, texts) => (texts ? `معاينة ${name}. النص: ${texts}` : `معاينة ${name}`),
  loading: "جارٍ تحميل المعاينات…",
  failed: "تعذّر تحميل المعاينات",
  failedBody: "تحقق من اتصالك ثم حاول مجددًا.",
  retry: "حاول مجددًا",
  names: {
    "animated-text": "نص متحرك",
    callout: "إشارة بسهم",
    "callout-box": "إشارة بإطار",
    "keyword-pop": "كلمة بارزة",
    "lower-third": "شريط الاسم",
    "progress-bar": "شريط التقدم",
    solid: "لون كامل",
    title: "بطاقة عنوان",
    "title-animation": "عنوان متحرك",
  },
};

export type ComponentGalleryCopy = typeof en;

export function componentGalleryCopy(language: Language): ComponentGalleryCopy {
  return language === "ar" ? ar : en;
}

export function useComponentGalleryCopy(): ComponentGalleryCopy {
  return componentGalleryCopy(useMessages().language);
}
