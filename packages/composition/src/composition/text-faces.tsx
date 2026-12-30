import React, { useLayoutEffect, useState } from "react";
import { useDelayRender } from "remotion";
import type { TextFaces } from "../application/ports.js";
import { useFontError, useMediaSource } from "./media-source.js";

const INSTALLED = '"DejaVu Sans", "Noto Color Emoji", sans-serif';
type Role = keyof TextFaces;
/** A family that exists only on this page. Its faces are the planned files of the role. */
const family = (role: Role) => `ea-${role}`;

/** The text styles of a role. Without a planned file they are what they were before US-407. */
export function textStyle(faces: TextFaces | null | undefined, role: Role): React.CSSProperties {
  if (!faces?.[role].length) return { fontFamily: INSTALLED };
  return {
    fontFamily: `"${family(role)}", ${INSTALLED}`,
    // Overlapping contours of a variable font would show an outline inside the letters.
    paintOrder: "stroke fill",
  };
}

/** Holds back the first frame until every planned file is loaded. A file that fails stops the
 * render, or is reported to the preview, because the browser would draw its text with another font
 * and say nothing. The faces are fixed for one mount. */
export const WithTextFaces: React.FC<{
  faces: TextFaces | null | undefined;
  children: React.ReactNode;
}> = ({ faces, children }) => {
  const planned = (["captions", "titles"] as const).flatMap((role) =>
    // The browser asks the face that was added last first, and the plan lists the best one first.
    [...(faces?.[role] ?? [])].reverse().map((face) => ({ role, ...face })),
  );
  const url = useMediaSource(),
    onFontError = useFontError();
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [ready, setReady] = useState(planned.length === 0);
  const [handle] = useState(() => (planned.length === 0 ? null : delayRender("Text fonts")));
  useLayoutEffect(() => {
    if (handle === null) return;
    let mounted = true;
    const added = planned.map(({ role, name, unicodeRange }) => {
      const face = new FontFace(family(role), `url(${JSON.stringify(url(name))})`, {
        unicodeRange,
        // The files say how tall their lines are, and an uploaded one can say anything.
        ascentOverride: "110%",
        descentOverride: "40%",
        lineGapOverride: "0%",
      });
      document.fonts.add(face);
      return face;
    });
    Promise.all(added.map((face) => face.load())).then(
      () => mounted && setReady(true),
      () => {
        if (!mounted) return;
        if (onFontError) onFontError();
        else cancelRender(new Error("Text font could not be loaded."));
      },
    );
    return () => {
      mounted = false;
      for (const face of added) document.fonts.delete(face);
    };
  }, []);
  // After the commit that shows the text, so no frame is captured without it.
  useLayoutEffect(() => {
    if (ready && handle !== null) continueRender(handle);
  }, [ready, handle, continueRender]);
  return ready ? <>{children}</> : null;
};
