import React from "react";
import { textRuns } from "../application/text-runs.js";

export const UnicodeText: React.FC<{ text: string }> = ({ text }) => (
  <>
    {textRuns(text).map((run, i) =>
      run.emoji ? (
        <span key={i} style={{ fontFamily: "Noto Color Emoji" }}>
          {run.text}
        </span>
      ) : (
        run.text
      ),
    )}
  </>
);
