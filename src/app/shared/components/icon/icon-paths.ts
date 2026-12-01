/**
 * Icon geometry.
 *
 * Stroke icons are drawn on a 24×24 grid so they stay crisp at any size; brand marks use their
 * standard filled silhouettes. Kept in-repo (rather than pulling an icon package) so the bundle
 * ships only the glyphs the interface actually uses.
 */
export interface IconDefinition {
  paths: string[];
  filled?: boolean;
  circles?: { cx: number; cy: number; r: number }[];
}

const ICON_MAP = {
  youtube: {
    filled: true,
    paths: [
      'M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4L15.8 12Z',
    ],
  },
  instagram: {
    paths: [
      'M12 2.2c3.2 0 3.6 0 4.8.1 1.2.1 2 .2 2.6.5.7.3 1.2.6 1.7 1.1.5.5.9 1 1.1 1.7.2.6.4 1.4.5 2.6.1 1.2.1 1.6.1 4.8s0 3.6-.1 4.8c-.1 1.2-.2 2-.5 2.6a4.6 4.6 0 0 1-1.1 1.7 4.6 4.6 0 0 1-1.7 1.1c-.6.2-1.4.4-2.6.5-1.2.1-1.6.1-4.8.1s-3.6 0-4.8-.1c-1.2-.1-2-.2-2.6-.5a4.6 4.6 0 0 1-1.7-1.1 4.6 4.6 0 0 1-1.1-1.7c-.2-.6-.4-1.4-.5-2.6C2.2 15.6 2.2 15.2 2.2 12s0-3.6.1-4.8c.1-1.2.2-2 .5-2.6.3-.7.6-1.2 1.1-1.7.5-.5 1-.9 1.7-1.1.6-.2 1.4-.4 2.6-.5C8.4 2.2 8.8 2.2 12 2.2Z',
    ],
  },
  sun: {
    paths: ['M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4'],
    circles: [{ cx: 12, cy: 12, r: 4 }],
  },
  moon: { paths: ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z'] },
  menu: { paths: ['M4 7h16M4 12h16M4 17h16'] },
  close: { paths: ['M6 6l12 12M18 6 6 18'] },
  'arrow-right': { paths: ['M4 12h15M13 6l6 6-6 6'] },
  'arrow-down': { paths: ['M12 4v15M6 13l6 6 6-6'] },
  check: { paths: ['M20 6 9 17l-5-5'] },
  'check-circle': { paths: ['M8.5 12.5 11 15l4.5-5'] , circles: [{ cx: 12, cy: 12, r: 9 }] },
  alert: { paths: ['M10.3 3.9 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', 'M12 9v4M12 17h.01'] },
  info: { paths: ['M12 11v5M12 8h.01'], circles: [{ cx: 12, cy: 12, r: 9 }] },
  clipboard: { paths: ['M9 4H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2', 'M9 2.5h6a1 1 0 0 1 1 1V5H8V3.5a1 1 0 0 1 1-1Z', 'M9 12h6M9 16h4'] },
  download: { paths: ['M21 15v3a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-3', 'M7.5 10.5 12 15l4.5-4.5', 'M12 15V3'] },
  cancel: { paths: ['M9 9l6 6M15 9l-6 6'], circles: [{ cx: 12, cy: 12, r: 9 }] },
  loader: { paths: ['M21 12a9 9 0 1 1-6.4-8.6'] },
  video: { paths: ['M22 8.2 15.6 12 22 15.8V8.2Z', 'M4 5h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z'] },
  music: { paths: ['M9 18V5.5l11-2.2V15', 'M6.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM17.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z'] },
  file: { paths: ['M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8Z', 'M14 2.5V8h5.5'] },
  shield: { paths: ['M12 21.5s7.5-3.8 7.5-9.5V5.5L12 2.8 4.5 5.5V12c0 5.7 7.5 9.5 7.5 9.5Z', 'M9 12l2 2 4-4'] },
  zap: { paths: ['M13 2.5 4 14h7l-1 7.5L19 10h-7l1-7.5Z'] },
  lock: { paths: ['M6.5 10.5h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z', 'M8.5 10.5V7a3.5 3.5 0 1 1 7 0v3.5'] },
  server: { paths: ['M3.5 5.5h17v5h-17v-5ZM3.5 13.5h17v5h-17v-5Z', 'M7 8h.01M7 16h.01'] },
  clock: { paths: ['M12 7.5V12l3 2'], circles: [{ cx: 12, cy: 12, r: 9 }] },
  refresh: { paths: ['M20.5 12a8.5 8.5 0 1 1-2.6-6.1', 'M20.5 3.5v5h-5'] },
  'external-link': { paths: ['M14 4h6v6', 'M20 4 11 13', 'M18 14v4.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5'] },
  terminal: { paths: ['m5 16 4.5-4L5 8', 'M12.5 18h6'] },
  link: { paths: ['M9.5 14.5 14.5 9.5', 'M11 6.5 12.8 4.7a3.9 3.9 0 0 1 5.5 5.5L16.5 12', 'M13 17.5l-1.8 1.8a3.9 3.9 0 0 1-5.5-5.5L7.5 12'] },
  layers: { paths: ['M12 3 3 7.5l9 4.5 9-4.5L12 3Z', 'M3 12.5 12 17l9-4.5', 'M3 17 12 21.5 21 17'] },
  scale: { paths: ['M12 4v16', 'M6 8H3l2.5 5L8 8H5', 'M18 8h-3l2.5 5L20 8h-2', 'M8 20h8'] },
  eye: { paths: ['M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z'], circles: [{ cx: 12, cy: 12, r: 3 }] },
};

export type IconName = keyof typeof ICON_MAP;

/** Widened to the interface so optional fields (filled / circles) are uniformly accessible. */
export const ICONS: Record<IconName, IconDefinition> = ICON_MAP;
