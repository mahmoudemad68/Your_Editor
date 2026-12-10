import { buildFixture } from "./build";

/** Arabic lesson sample. All lines are authored for the demo. */
export const lessonAr = buildFixture({
  scenarioId: "lesson-ar",
  key: "lesson_ar",
  title: "Arabic lesson",
  nativeTitle: { text: "درس قصير", lang: "ar", dir: "rtl" },
  description: "A 60-second sample Arabic lesson with right-to-left captions.",
  languages: ["ar"],
  projectName: "درس تجريبي: أساسيات المونتاج",
  mediaFilename: "sample-arabic-lesson.mp4",
  durationUs: "60000000",
  transcriptLanguage: "ar",
  direction: "rtl",
  segments: [
    ["0", "5000000", "مرحبًا بكم في هذا الدرس التجريبي."],
    ["5000000", "12000000", "سنتعلم اليوم كيف نختصر الفيديو الطويل."],
    ["12000000", "20000000", "أولًا، نختار أهم فكرة في البداية."],
    ["20000000", "31000000", "ثانيًا، نضيف ترجمة واضحة وسهلة القراءة."],
    ["31000000", "45000000", "ثالثًا، نحذف الفترات الصامتة الطويلة."],
    ["45000000", "60000000", "شكرًا لمتابعتكم هذا الدرس التجريبي."],
  ],
  note: "Simulated Arabic lesson. Transcript, timings and results are authored sample data.",
});
