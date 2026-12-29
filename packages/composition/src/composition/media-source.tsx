import React, { createContext, useContext } from "react";
import { staticFile } from "remotion";

/** Turns the name of an asset, a soundtrack or a font file into the URL the browser loads. */
export type MediaSource = (name: string) => string;

/**
 * Renders resolve names against the executor's local bundle server, which is the default. Only
 * the in-browser preview provides another source, so no render input can name a remote URL.
 */
const Source = createContext<MediaSource>(staticFile);
/** Null in a render: a font that does not load stops it. */
const FontError = createContext<(() => void) | null>(null);

export const useMediaSource = () => useContext(Source);
export const useFontError = () => useContext(FontError);

export const MediaSourceProvider: React.FC<{
  resolve: MediaSource;
  /** A text font did not load. The composition stays empty until it gets another source. */
  onFontError: () => void;
  children: React.ReactNode;
}> = ({ resolve, onFontError, children }) => (
  <Source.Provider value={resolve}>
    <FontError.Provider value={onFontError}>{children}</FontError.Provider>
  </Source.Provider>
);
