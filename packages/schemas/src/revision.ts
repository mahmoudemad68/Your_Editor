/** US-415: one small change to an existing edit, such as "make the captions larger". */
import { z } from "zod";

const whole = z.number().int().nonnegative();
const time = z.string().regex(/^(0|[1-9][0-9]{0,9})$/);
/** An hour: no timeline of this product is longer. */
const milliseconds = whole.max(3_600_000);
const level = z.number().min(-60).max(12);

export const revisionCaptionColors = {
  white: "#ffffff",
  black: "#000000",
  yellow: "#ffff00",
  orange: "#ffa500",
  red: "#ff4d4d",
  pink: "#ff99cc",
  green: "#00ff00",
  cyan: "#00ffff",
  blue: "#4da6ff",
} as const;
const captionColor = z.enum(
  Object.keys(revisionCaptionColors) as (keyof typeof revisionCaptionColors)[],
);
const which = z.enum(["only", "first", "last", "every"]);

/** What a model may say about a revision request. It repeats what the creator asked for and has no
 * field for a tool, an ID, a project, a level of creativity or a setting. Times are only those that
 * the request states. Trusted code finds what they refer to. */
export const RevisionReadingSchema = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("remove"),
    reference: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("topic"),
        /** Words of the request, unchanged. Any other words are refused. */
        phrase: z
          .string()
          .min(1)
          .max(120)
          .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
        which,
      }),
      z.strictObject({ kind: z.literal("range"), startMs: milliseconds, endMs: milliseconds }),
      z.strictObject({ kind: z.literal("first"), durationMs: milliseconds.min(1) }),
      z.strictObject({ kind: z.literal("last"), durationMs: milliseconds.min(1) }),
    ]),
  }),
  z.strictObject({ intent: z.literal("split"), atMs: milliseconds }),
  z.strictObject({ intent: z.literal("caption_size"), direction: z.enum(["larger", "smaller"]) }),
  z.strictObject({ intent: z.literal("caption_color"), color: captionColor }),
  z.strictObject({
    intent: z.literal("volume"),
    element: z.enum(["music", "voice"]),
    direction: z.enum(["louder", "quieter"]),
  }),
  z.strictObject({
    intent: z.literal("refused"),
    reason: z.enum([
      "b_roll",
      "pacing",
      "structure",
      "caption_text",
      "several_changes",
      "unclear",
      "other",
    ]),
  }),
]);
export type RevisionReading = z.infer<typeof RevisionReadingSchema>;
/** The same closed shape for a provider. The runtime parse stays mandatory. */
export const revisionReadingJsonSchema = z.toJSONSchema(RevisionReadingSchema);

export const MAX_SAID_WORDS = 5;
export const MAX_SAID_LENGTH = 30;
/** What a revision does. Times are those of the video before the revision. Only `said` is text. */
export const RevisionChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("removed"),
    reference: z.enum(["topic", "time"]),
    /** From the start of the first cut to the end of the last one. */
    startUs: time,
    endUs: time,
    cuts: whole.min(1).max(100),
    removedUs: time,
    /** Words of the transcript that a topic was found by, so that a wrong match is visible. Only
     * letters, marks and digits, with an apostrophe between two of them ("don't") or a number sign
     * between two digits ("2,500", "5:30"). A removal by time has none. */
    said: z
      .array(
        z
          .string()
          .max(MAX_SAID_LENGTH)
          .regex(
            /^(?:[\p{L}\p{N}\p{M}]|(?<=[\p{L}\p{N}\p{M}])['’](?=[\p{L}\p{N}])|(?<=\p{N})[.,:/٫٬،](?=\p{N}))+$/u,
          ),
      )
      .max(MAX_SAID_WORDS),
  }),
  z.strictObject({ kind: z.literal("split"), atUs: time }),
  z.strictObject({
    kind: z.literal("caption_size"),
    from: whole.min(8).max(96),
    to: whole.min(8).max(96),
  }),
  z.strictObject({ kind: z.literal("caption_color"), color: captionColor }),
  z.strictObject({
    kind: z.literal("volume"),
    element: z.enum(["music", "voice"]),
    fromDb: level,
    toDb: level,
  }),
]);
export type RevisionChange = z.infer<typeof RevisionChangeSchema>;

export const revisionTextSchema = z.strictObject({
  en: z.string().min(1).max(300),
  ar: z.string().min(1).max(300),
});
export type RevisionText = z.infer<typeof revisionTextSchema>;

/** Minutes, seconds and tenths: 21_500_000 is 0:21.5. */
function clock(us: bigint): string {
  const tenths = (us + 50_000n) / 100_000n,
    seconds = (tenths / 10n) % 60n;
  return `${tenths / 600n}:${String(seconds).padStart(2, "0")}.${tenths % 10n}`;
}
const seconds = (us: bigint) => String(Number((us + 50_000n) / 100_000n) / 10);
const decibels = (db: number) => String(Math.round(db * 10) / 10);
const colorNames: Record<keyof typeof revisionCaptionColors, string> = {
  white: "الأبيض",
  black: "الأسود",
  yellow: "الأصفر",
  orange: "البرتقالي",
  red: "الأحمر",
  pink: "الوردي",
  green: "الأخضر",
  cyan: "السماوي",
  blue: "الأزرق",
};
/** The change in one or two sentences. The only text in it that is not ours is the words that a topic
 * was found by. */
export function revisionSummary(change: RevisionChange): RevisionText {
  switch (change.kind) {
    case "removed": {
      const from = clock(BigInt(change.startUs)),
        to = clock(BigInt(change.endUs)),
        length = seconds(BigInt(change.removedUs)),
        one = change.cuts === 1,
        en = change.said.map((word) => `“${word}”`).join(", "),
        ar = change.said.map((word) => `«${word}»`).join("، "),
        said = {
          en: en && ` ${one ? "It" : "They"} said ${en}.`,
          ar: ar && ` ${one ? "ورد فيه" : "ورد فيها"} ${ar}.`,
        };
      return one
        ? {
            en: `Removed ${from} to ${to} (${length} seconds).${said.en} Nothing else changed.`,
            ar: `حُذف المقطع من ${from} إلى ${to} (${length} ثانية).${said.ar} لم يتغير أي شيء آخر.`,
          }
        : {
            en: `Removed ${change.cuts} parts between ${from} and ${to} (${length} seconds).${said.en} Nothing else changed.`,
            ar: `حُذفت أجزاء عددها ${change.cuts} بين ${from} و${to} (${length} ثانية).${said.ar} لم يتغير أي شيء آخر.`,
          };
    }
    case "split": {
      const at = clock(BigInt(change.atUs));
      return {
        en: `Split the clip at ${at}. The video looks and sounds the same.`,
        ar: `قُسم المقطع عند ${at}. لم تتغير صورة الفيديو ولا صوته.`,
      };
    }
    case "caption_size":
      return change.to > change.from
        ? {
            en: `Made the captions larger: size ${change.from} to ${change.to}. Nothing else changed.`,
            ar: `كُبّرت الترجمة من الحجم ${change.from} إلى ${change.to}. لم يتغير أي شيء آخر.`,
          }
        : {
            en: `Made the captions smaller: size ${change.from} to ${change.to}. Nothing else changed.`,
            ar: `صُغّرت الترجمة من الحجم ${change.from} إلى ${change.to}. لم يتغير أي شيء آخر.`,
          };
    case "caption_color":
      return {
        en: `Changed the caption color to ${change.color}. Nothing else changed.`,
        ar: `تغيّر لون الترجمة إلى ${colorNames[change.color]}. لم يتغير أي شيء آخر.`,
      };
    case "volume": {
      const from = decibels(change.fromDb),
        to = decibels(change.toDb),
        louder = change.toDb > change.fromDb;
      return change.element === "music"
        ? {
            en: `Made the music ${louder ? "louder" : "quieter"}: ${from} dB to ${to} dB. Nothing else changed.`,
            ar: `${louder ? "رُفع" : "خُفض"} صوت الموسيقى من ${from} إلى ${to} ديسيبل. لم يتغير أي شيء آخر.`,
          }
        : {
            en: `Made the voice ${louder ? "louder" : "quieter"}: ${from} dB to ${to} dB. Nothing else changed.`,
            ar: `${louder ? "رُفع" : "خُفض"} صوت المتحدث من ${from} إلى ${to} ديسيبل. لم يتغير أي شيء آخر.`,
          };
    }
  }
}

/** Why a revision was refused, and what the creator can do. A refused revision changes nothing. */
const refusals = {
  topic_not_found: {
    en: "No sentence in the video mentions this topic. Use a word that is said in the video, or give the times.",
    ar: "لا توجد جملة في الفيديو تذكر هذا الموضوع. استخدم كلمة قيلت في الفيديو أو حدد الوقت.",
  },
  topic_ambiguous: {
    en: "Several separate parts of the video mention this topic. Ask for the first, the last or every one, or give the times.",
    ar: "أجزاء منفصلة من الفيديو تذكر هذا الموضوع. اطلب الأول أو الأخير أو كلها، أو حدد الوقت.",
  },
  passage_unclear: {
    en: "The part about this topic has no clear start and end. Give the times.",
    ar: "الجزء الذي يتناول هذا الموضوع ليست له بداية ونهاية واضحتان. حدد الوقت.",
  },
  transcript_unavailable: {
    en: "The video has no usable transcript, so a topic cannot be found. Give the times.",
    ar: "لا يوجد نص منطوق صالح لهذا الفيديو، فلا يمكن البحث عن موضوع. حدد الوقت.",
  },
  time_outside_video: {
    en: "This time is not in the video.",
    ar: "هذا الوقت غير موجود في الفيديو.",
  },
  several_clips: {
    en: "This part covers more than one clip. Ask for one clip at a time.",
    ar: "هذا الجزء يشمل أكثر من مقطع. اطلب كل مقطع على حدة.",
  },
  cut_not_possible: {
    en: "This cut would leave a piece that is too short, or nothing at all.",
    ar: "هذا القص يترك جزءًا قصيرًا جدًا أو لا يترك شيئًا.",
  },
  silence_unqualified: {
    en: "This part is mostly silence. Automatic removal of silence is not available.",
    ar: "معظم هذا الجزء صمت. الحذف التلقائي للصمت غير متاح.",
  },
  silence_evidence_unavailable: {
    en: "The sound of this video was not measured, so a part cannot be removed safely.",
    ar: "لم يُقَس صوت هذا الفيديو، فلا يمكن حذف جزء منه بأمان.",
  },
  captions_unreadable: {
    en: "The captions would not be readable after this change.",
    ar: "لن تكون الترجمة مقروءة بعد هذا التغيير.",
  },
  no_captions: {
    en: "The video has no captions.",
    ar: "لا توجد ترجمة في الفيديو.",
  },
  several_caption_tracks: {
    en: "The video has more than one caption track. This request can change only one.",
    ar: "في الفيديو أكثر من مسار ترجمة. هذا الطلب يغير مسارًا واحدًا فقط.",
  },
  captions_not_yours: {
    en: "Another person made these captions. Only that person can change them.",
    ar: "أنشأ شخص آخر هذه الترجمة، ولا يمكن لغيره تغييرها.",
  },
  caption_size_limit: {
    en: "The captions cannot change further in this direction and stay readable.",
    ar: "لا يمكن تغيير حجم الترجمة أكثر في هذا الاتجاه مع بقائها مقروءة.",
  },
  caption_color_unreadable: {
    en: "Captions in this color cannot be read on their background.",
    ar: "لا يمكن قراءة الترجمة بهذا اللون على خلفيتها.",
  },
  no_music: {
    en: "The video has no background music.",
    ar: "لا توجد موسيقى خلفية في الفيديو.",
  },
  volume_limit: {
    en: "The volume is already at its limit.",
    ar: "وصل مستوى الصوت إلى حده بالفعل.",
  },
  no_change: {
    en: "The video is already like this.",
    ar: "الفيديو على هذه الحال بالفعل.",
  },
  operation_unavailable: {
    en: "This kind of change is not available for this video.",
    ar: "هذا النوع من التغيير غير متاح لهذا الفيديو.",
  },
  b_roll_unsupported: {
    en: "B-roll cannot be changed by a request yet.",
    ar: "لا يمكن تغيير اللقطات الإضافية بطلب مكتوب بعد.",
  },
  pacing_unsupported: {
    en: "The pace of the video cannot be changed by a request yet.",
    ar: "لا يمكن تغيير إيقاع الفيديو بطلب مكتوب بعد.",
  },
  structure_unsupported: {
    en: "Parts such as the hook are not marked in the video. Give a topic or the times.",
    ar: "أجزاء مثل الافتتاحية غير محددة في الفيديو. اذكر موضوعًا أو حدد الوقت.",
  },
  caption_text_unsupported: {
    en: "The words of the captions cannot be changed by a request yet.",
    ar: "لا يمكن تغيير كلمات الترجمة بطلب مكتوب بعد.",
  },
  several_changes: {
    en: "The request asks for more than one change. Send them one at a time.",
    ar: "يتضمن الطلب أكثر من تغيير. أرسل كل تغيير على حدة.",
  },
  request_unclear: {
    en: "It is not clear what to change. Name the element, the topic or the time.",
    ar: "ليس واضحًا ما المطلوب تغييره. اذكر العنصر أو الموضوع أو الوقت.",
  },
  request_unsupported: {
    en: "This change is not supported yet.",
    ar: "هذا التغيير غير مدعوم بعد.",
  },
} as const satisfies Record<string, RevisionText>;
export type RevisionRefusalReason = keyof typeof refusals;
export const revisionRefusalReason = z.enum(Object.keys(refusals) as RevisionRefusalReason[]);
export const revisionRefusalText = (reason: RevisionRefusalReason): RevisionText =>
  refusals[reason];

/** Shown with a run, once its change is saved. */
export const RunRevisionSchema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  change: RevisionChangeSchema,
  summary: revisionTextSchema,
});
export type RunRevision = z.infer<typeof RunRevisionSchema>;
export const runRevision = (change: RevisionChange): RunRevision => ({
  schemaVersion: "1.0.0",
  change,
  summary: revisionSummary(change),
});
