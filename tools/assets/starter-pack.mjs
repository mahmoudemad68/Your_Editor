/** What the starter pack holds. Everything here is written for this project: no third-party media. */

// Chord shapes in half steps above the root.
const MAJOR = [4, 7];
const MINOR = [3, 7];
const MAJOR7 = [4, 7, 11];
const MINOR7 = [3, 7, 10];
const SUS = [5, 7];
/** Four-bar progressions. Numbers are MIDI notes. */
const PROGRESSIONS = {
  open: [
    [45, ...SUS],
    [48, ...MAJOR],
    [43, ...SUS],
    [41, ...MAJOR7],
  ],
  bright: [
    [48, ...MAJOR],
    [43, ...MAJOR],
    [45, ...MINOR],
    [41, ...MAJOR],
  ],
  warm: [
    [41, ...MAJOR7],
    [40, ...MINOR7],
    [38, ...MINOR7],
    [43, ...MAJOR],
  ],
  dark: [
    [45, ...MINOR],
    [41, ...MAJOR],
    [38, ...MINOR],
    [40, ...MINOR],
  ],
};
const track = (name, bpm, moods, progression, arp, drums, brightness) => ({
  name,
  bpm,
  moods,
  chords: PROGRESSIONS[progression],
  arp,
  drums,
  brightness,
});
export const MUSIC = [
  track("Still Water", 60, ["calm", "peaceful"], "open", 0, false, 0),
  track("Slow Morning", 66, ["calm", "warm"], "warm", 4, false, 0.1),
  track("Night Study", 72, ["focused", "calm"], "warm", 8, true, 0.05),
  track("Paper Boats", 76, ["dreamy", "gentle"], "bright", 8, false, 0.1),
  track("Long Shadows", 80, ["dark", "tense"], "dark", 0, true, 0.2),
  track("Quiet Proof", 84, ["serious", "focused"], "dark", 4, false, 0.1),
  track("Warm Desk", 88, ["warm", "friendly"], "warm", 8, true, 0.15),
  track("Open Window", 92, ["hopeful", "gentle"], "open", 8, false, 0.2),
  track("Side Street", 96, ["relaxed", "friendly"], "warm", 8, true, 0.2),
  track("First Draft", 100, ["curious", "focused"], "open", 8, true, 0.2),
  track("Clear Signal", 104, ["corporate", "confident"], "bright", 8, true, 0.2),
  track("Good News", 108, ["happy", "hopeful"], "bright", 16, true, 0.25),
  track("Moving On", 112, ["uplifting", "confident"], "bright", 8, true, 0.3),
  track("Deadline", 120, ["tense", "driving"], "dark", 16, true, 0.3),
  track("Full Speed", 128, ["energetic", "driving"], "bright", 16, true, 0.35),
  track("Last Lap", 140, ["energetic", "epic"], "dark", 16, true, 0.4),
];

const effect = (name, tags, sound) => ({ name, tags, sound });
export const SOUND_EFFECTS = [
  effect("Soft Click", ["click", "interface"], {
    seconds: 0.08,
    from: 1800,
    to: 900,
    noise: 0.2,
    decay: 60,
  }),
  effect("Hard Click", ["click", "interface"], {
    seconds: 0.06,
    from: 3200,
    to: 1600,
    noise: 0.5,
    decay: 90,
  }),
  effect("Pop", ["pop", "interface"], { seconds: 0.15, from: 300, to: 900, noise: 0, decay: 25 }),
  effect("Low Pop", ["pop", "interface"], {
    seconds: 0.18,
    from: 160,
    to: 420,
    noise: 0,
    decay: 20,
  }),
  effect("Tick", ["tick", "clock"], {
    seconds: 0.05,
    from: 4000,
    to: 3500,
    noise: 0.3,
    decay: 120,
  }),
  effect("Clock Ticks", ["tick", "clock"], {
    seconds: 0.5,
    from: 3600,
    to: 3000,
    noise: 0.3,
    decay: 100,
    repeat: 4,
  }),
  effect("Fast Whoosh", ["whoosh", "transition"], {
    seconds: 0.4,
    from: 400,
    to: 5000,
    noise: 1,
    decay: 3,
    attack: 0.15,
  }),
  effect("Slow Whoosh", ["whoosh", "transition"], {
    seconds: 1,
    from: 200,
    to: 3500,
    noise: 1,
    decay: 1.5,
    attack: 0.5,
  }),
  effect("Falling Whoosh", ["whoosh", "transition"], {
    seconds: 0.7,
    from: 5000,
    to: 200,
    noise: 1,
    decay: 2,
    attack: 0.1,
  }),
  effect("Swipe", ["swipe", "transition"], {
    seconds: 0.25,
    from: 1500,
    to: 6000,
    noise: 1,
    decay: 6,
    attack: 0.06,
  }),
  effect("Riser", ["riser", "tension"], {
    seconds: 2,
    from: 120,
    to: 1800,
    noise: 0.35,
    decay: 0,
    attack: 1.5,
  }),
  effect("Drop", ["drop", "tension"], { seconds: 1.5, from: 900, to: 40, noise: 0.1, decay: 1 }),
  effect("Deep Impact", ["impact", "hit"], {
    seconds: 1.2,
    from: 110,
    to: 35,
    noise: 0.15,
    decay: 4,
  }),
  effect("Short Impact", ["impact", "hit"], {
    seconds: 0.4,
    from: 180,
    to: 50,
    noise: 0.4,
    decay: 10,
  }),
  effect("Bell", ["bell", "notification"], {
    seconds: 1.5,
    from: 1320,
    to: 1318,
    noise: 0,
    decay: 3,
  }),
  effect("High Bell", ["bell", "notification"], {
    seconds: 1,
    from: 2093,
    to: 2090,
    noise: 0,
    decay: 5,
  }),
  effect("Double Beep", ["beep", "notification"], {
    seconds: 0.15,
    from: 1000,
    to: 1000,
    noise: 0,
    decay: 4,
    repeat: 2,
  }),
  effect("Error Buzz", ["buzz", "error"], {
    seconds: 0.35,
    from: 150,
    to: 140,
    noise: 0.25,
    decay: 2,
  }),
  effect("Success Chirp", ["chirp", "success"], {
    seconds: 0.3,
    from: 700,
    to: 1400,
    noise: 0,
    decay: 5,
  }),
  effect("Camera Shutter", ["shutter", "camera"], {
    seconds: 0.09,
    from: 5000,
    to: 2500,
    noise: 0.95,
    decay: 45,
    repeat: 2,
  }),
];

const PALETTES = [
  { name: "Sunset", tags: ["warm", "orange"], colors: ["ff7e5f", "feb47b", "8a2387"] },
  { name: "Ocean", tags: ["cool", "blue"], colors: ["0f2027", "2c7da0", "a9d6e5"] },
  { name: "Forest", tags: ["natural", "green"], colors: ["081c15", "2d6a4f", "95d5b2"] },
  { name: "Violet", tags: ["cool", "purple"], colors: ["240046", "7b2cbf", "e0aaff"] },
  { name: "Slate", tags: ["neutral", "gray"], colors: ["212529", "6c757d", "ced4da"] },
  { name: "Ember", tags: ["warm", "red"], colors: ["370617", "d00000", "ffba08"] },
  { name: "Sand", tags: ["warm", "beige"], colors: ["7f5539", "ddb892", "ede0d4"] },
  { name: "Mint", tags: ["cool", "green"], colors: ["134e4a", "2dd4bf", "ccfbf1"] },
  { name: "Rose", tags: ["warm", "pink"], colors: ["590d22", "ff4d6d", "ffccd5"] },
  { name: "Midnight", tags: ["dark", "blue"], colors: ["03071e", "14213d", "3a86ff"] },
];
const LOOKS = [
  { name: "Drift", tags: ["gradient", "slow"], type: "linear", speed: 0.005 },
  { name: "Sweep", tags: ["gradient", "fast"], type: "linear", speed: 0.03 },
  { name: "Glow", tags: ["radial", "slow"], type: "radial", speed: 0.01 },
  { name: "Fan", tags: ["circular", "rotation"], type: "circular", speed: 0.015 },
  { name: "Spiral", tags: ["spiral", "rotation"], type: "spiral", speed: 0.015 },
];
/** The first five palettes are landscape and the other five portrait. */
export const BROLL = PALETTES.flatMap((palette, index) =>
  LOOKS.map((look) => ({
    name: `${palette.name} ${look.name}`,
    tags: [
      "background",
      "abstract",
      index < 5 ? "landscape" : "portrait",
      ...palette.tags,
      ...look.tags,
    ],
    width: index < 5 ? 1280 : 720,
    height: index < 5 ? 720 : 1280,
    colors: palette.colors,
    type: look.type,
    speed: look.speed,
  })),
);

const icon = (name, tags, body) => ({ name, tags, body });
const line = (d) => `<path d="${d}"/>`;
export const ICONS = [
  icon("Play", ["playback"], '<polygon points="7,4 20,12 7,20"/>'),
  icon("Pause", ["playback"], line("M8 5V19M16 5V19")),
  icon("Stop", ["playback"], '<rect x="6" y="6" width="12" height="12"/>'),
  icon(
    "Forward",
    ["playback"],
    '<polygon points="4,5 12,12 4,19"/><polygon points="12,5 20,12 12,19"/>',
  ),
  icon(
    "Rewind",
    ["playback"],
    '<polygon points="20,5 12,12 20,19"/><polygon points="12,5 4,12 12,19"/>',
  ),
  icon("Arrow Up", ["arrow"], line("M12 20V4M5 11L12 4L19 11")),
  icon("Arrow Down", ["arrow"], line("M12 4V20M5 13L12 20L19 13")),
  icon("Arrow Left", ["arrow"], line("M20 12H4M11 5L4 12L11 19")),
  icon("Arrow Right", ["arrow"], line("M4 12H20M13 5L20 12L13 19")),
  icon("Check", ["status"], line("M4 13L9 18L20 6")),
  icon("Cross", ["status"], line("M5 5L19 19M19 5L5 19")),
  icon("Plus", ["action"], line("M12 4V20M4 12H20")),
  icon("Minus", ["action"], line("M4 12H20")),
  icon("Warning", ["status"], '<polygon points="12,3 22,20 2,20"/>' + line("M12 9V14M12 17V17.5")),
  icon("Info", ["status"], '<circle cx="12" cy="12" r="9"/>' + line("M12 11V17M12 7V7.5")),
  icon("Clock", ["time"], '<circle cx="12" cy="12" r="9"/>' + line("M12 6V12L16 14")),
  icon("Search", ["action"], '<circle cx="10" cy="10" r="6"/>' + line("M15 15L21 21")),
  icon(
    "Star",
    ["rating"],
    '<polygon points="12,3 14.6,9.2 21,9.7 16.1,14 17.6,20.5 12,17 6.4,20.5 7.9,14 3,9.7 9.4,9.2"/>',
  ),
  icon(
    "Heart",
    ["rating"],
    line("M12 20C5 15 3 12 3 8.5A4.5 4.5 0 0 1 12 7A4.5 4.5 0 0 1 21 8.5C21 12 19 15 12 20Z"),
  ),
  icon(
    "Person",
    ["people"],
    '<circle cx="12" cy="8" r="4"/>' + line("M4 21C4 16 8 14 12 14S20 16 20 21"),
  ),
  icon("Home", ["place"], line("M3 12L12 4L21 12M6 10V20H18V10")),
  icon(
    "Mail",
    ["contact"],
    '<rect x="3" y="6" width="18" height="12" rx="1"/>' + line("M3 7L12 14L21 7"),
  ),
  icon(
    "Camera",
    ["media"],
    '<rect x="2" y="7" width="20" height="13" rx="2"/><circle cx="12" cy="13" r="4"/>' +
      line("M8 7L9.5 4H14.5L16 7"),
  ),
  icon("Bar Chart", ["data"], line("M4 20H20M7 20V12M12 20V6M17 20V9")),
];
