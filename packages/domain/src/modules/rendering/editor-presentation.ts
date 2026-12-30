/**
 * How the editor presents a saved timeline that carries no presentation of its own. The render
 * Job producer and the in-browser preview (US-418) both read it, so they cannot disagree.
 */
export function editorPresentation() {
  return {
    background: "#000000",
    components: [] as never[],
    captionStyle: {
      color: "#ffffff",
      background: "#000000",
      fontSize: 48,
      direction: "auto" as const,
    },
  };
}
