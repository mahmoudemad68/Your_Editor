/**
 * Builds the default sans stack from next/font family lists such as `'Inter', 'Inter Fallback'`.
 *
 * Each list is the web font followed by its metric-adjusted local fallback (`local(Arial)`, which
 * has no unicode-range). Inter has no Arabic glyphs, so Arabic text would reach Inter's fallback
 * before Noto Sans Arabic, and Arial does contain Arabic on Windows and macOS. The Arabic face
 * therefore goes straight after the Latin face, ahead of every local fallback.
 */
export function composeSansStack(latin: string, arabic: string): string {
  const [latinFace, ...latinFallbacks] = families(latin);
  const [arabicFace] = families(arabic);
  return [latinFace, arabicFace, ...latinFallbacks].filter(Boolean).join(", ");
}

function families(list: string): string[] {
  return list
    .split(",")
    .map((family) => family.trim())
    .filter(Boolean);
}
