"use client";

import { useEditorCopy } from "./copy";

import { Dialog } from "../ui/dialog";
import { Kbd } from "../ui/surfaces";

/** Editor keyboard shortcuts. They are ignored while typing in a field. */
export const SHORTCUTS: readonly { keys: readonly string[]; action: string }[] = [
  { keys: ["Space"], action: "Play or pause the preview" },
  { keys: [",", "."], action: "Previous or next frame (with Shift: 10 frames)" },
  { keys: ["←", "→"], action: "On the scrubber: previous or next frame" },
  { keys: ["Home", "End"], action: "On the scrubber: start or end" },
  { keys: ["S"], action: "Split the selected clip at the playhead" },
  { keys: ["[", "]"], action: "Set the trim start or end draft to the playhead" },
  { keys: ["Shift+F10"], action: "Open the selected clip's actions" },
  { keys: ["Ctrl+Z"], action: "Undo (where the workspace supports it)" },
  { keys: ["Ctrl+Shift+Z"], action: "Redo (where the workspace supports it)" },
  { keys: ["?"], action: "Show these shortcuts" },
  { keys: ["Esc"], action: "Close a menu or dialog" },
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const copyText = useEditorCopy();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      variant="default"
      title={copyText("Keyboard shortcuts")}
      description={copyText("Shortcuts work while focus is in the editor and not in a text field.")}
      closeLabel={copyText("Close shortcuts")}
    >
      <dl className="grid max-h-[60vh] gap-ui-8 overflow-y-auto">
        {SHORTCUTS.map((shortcut) => (
          <div
            key={copyText(shortcut.action)}
            className="grid grid-cols-[auto_1fr] items-center gap-ui-12"
          >
            <dt className="flex gap-ui-4">
              {shortcut.keys.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </dt>
            <dd className="text-sm">{copyText(shortcut.action)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
