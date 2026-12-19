/** Never intercept editing, IME composition, keys consumed by another widget, or repeats. */
export function workspaceShortcut(event: KeyboardEvent): "palette" | "shortcuts" | undefined {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey
  )
    return undefined;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest(
        'input, textarea, select, [role="textbox"], [role="combobox"], [contenteditable]:not([contenteditable="false"])',
      ))
  )
    return undefined;
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    (event.code === "KeyK" || event.key.toLowerCase() === "k")
  )
    return "palette";
  if (!event.ctrlKey && !event.metaKey && (event.key === "?" || event.key === "؟"))
    return "shortcuts";
  return undefined;
}
