import React, { createContext, useContext } from "react";
import { staticFile } from "remotion";

/** Turns an asset name into the URL the browser loads. */
export type MediaSource = (name: string) => string;

/**
 * Renders resolve names against the executor's local bundle server, which is the default. Only
 * the in-browser preview provides another source, so no render input can name a remote URL.
 */
const Source = createContext<MediaSource>(staticFile);

export const useMediaSource = () => useContext(Source);

export const MediaSourceProvider: React.FC<{
  resolve: MediaSource;
  children: React.ReactNode;
}> = ({ resolve, children }) => <Source.Provider value={resolve}>{children}</Source.Provider>;
