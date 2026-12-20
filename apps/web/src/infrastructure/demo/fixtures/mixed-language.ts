import { buildFixture } from "./build";

/** Mixed Arabic/English sample. Language regions describe ranges, not individual words. */
export const mixedLanguage = buildFixture({
  scenarioId: "mixed-language",
  key: "mixed_language",
  title: "Mixed Arabic and English talk",
  description: "A 75-second sample that switches between English and Arabic.",
  languages: ["en", "ar"],
  projectName: "Sample bilingual product talk",
  mediaFilename: "sample-bilingual-talk.mp4",
  durationUs: "75000000",
  transcriptLanguage: "en",
  direction: "auto",
  segments: [
    ["0", "6000000", "Hello everyone, and welcome."],
    ["6000000", "13000000", "أهلًا وسهلًا بكم جميعًا."],
    ["13000000", "24000000", "Today I will show the new editing workflow."],
    ["24000000", "36000000", "سنبدأ برفع الفيديو ثم نطلب التعديل."],
    ["36000000", "50000000", "The editor keeps every change reversible."],
    ["50000000", "75000000", "شكرًا لكم، and thank you for watching."],
  ],
  languageRegions: [
    ["0", "6000000", "en"],
    ["6000000", "13000000", "ar"],
    ["13000000", "24000000", "en"],
    ["24000000", "36000000", "ar"],
    ["36000000", "50000000", "en"],
    ["50000000", "75000000", "mixed"],
  ],
  note: "Simulated bilingual project. Language regions are authored, not model output.",
});
