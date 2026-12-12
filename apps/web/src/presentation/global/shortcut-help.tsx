"use client";

import { useMessages } from "../i18n";
import { Button } from "../ui/button";
import { Kbd } from "../ui/surfaces";
import { globalCopy } from "./copy";

// The editor's exported list is on the concurrent UI-B3 branch. Keep the actual editor bindings
// together here until that branch lands and these rows can share its definitions.
const editorShortcuts = [
  ["Space", "Play or pause the preview", "تشغيل المعاينة أو إيقافها مؤقتًا"],
  [
    ", / .",
    "Previous or next frame (with Shift: 10 frames)",
    "الإطار السابق أو التالي (مع Shift: عشرة إطارات)",
  ],
  ["← / →", "On the scrubber: previous or next frame", "على شريط التقديم: الإطار السابق أو التالي"],
  ["Home / End", "On the scrubber: start or end", "على شريط التقديم: البداية أو النهاية"],
  ["S", "Split the selected clip at the playhead", "تقسيم المقطع المحدّد عند رأس التشغيل"],
  ["[ / ]", "Set the trim start or end draft", "تعيين مسودة بداية الاقتصاص أو نهايته"],
  ["Shift+F10", "Open the selected clip’s actions", "فتح إجراءات المقطع المحدّد"],
  ["Ctrl+Z", "Undo where supported", "التراجع حيثما كان مدعومًا"],
  ["Ctrl+Shift+Z", "Redo where supported", "الإعادة حيثما كانت مدعومة"],
] as const;

export function ShortcutHelp({ close, editor }: { close: () => void; editor: boolean }) {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const shortcuts = [
    ["Ctrl / ⌘ + K", copy.palette],
    ["?", copy.shortcuts],
    ...(editor ? editorShortcuts.map(([key, en, ar]) => [key, language === "ar" ? ar : en]) : []),
    ["Esc", copy.close],
  ];

  return (
    <>
      <div
        role="region"
        aria-label={copy.shortcuts}
        tabIndex={0}
        className="max-h-[min(48dvh,24rem)] overflow-y-auto overscroll-contain p-0.5 outline-offset-[-2px]"
      >
        <dl className="grid gap-ui-8">
          {shortcuts.map(([key, label]) => (
            <div key={key} className="flex items-baseline justify-between gap-ui-8">
              <dt className="ui-label">{label}</dt>
              <dd className="shrink-0">
                <Kbd>{key}</Kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <Button className="mt-ui-16" size="md" onClick={close}>
        {copy.done}
      </Button>
    </>
  );
}
