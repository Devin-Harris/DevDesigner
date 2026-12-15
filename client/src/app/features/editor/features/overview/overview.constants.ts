/**
 * The canvas overview layer (docs/audits/08-canvas-rendering-profile.md): zoomed out over many
 * items, everything that isn't being worked on is drawn from cached canvas tiles instead of
 * thousands of DOM nodes. Raise OVERVIEW_ENTER_ZOOM to hand more of the editor to the canvas.
 */

/** The overview takes over below this zoom (the one setting to raise as the canvas renderer grows). */
export const OVERVIEW_ENTER_ZOOM = 0.35;
/** ...and hands back above this one (a gap, so a zoom hovering at the line doesn't flip back and forth). */
export const OVERVIEW_EXIT_ZOOM = 0.4;
/** Only with at least this many items near the view (fewer draw quickly enough as DOM). */
export const OVERVIEW_ENTER_ITEMS = 150;
export const OVERVIEW_EXIT_ITEMS = 100;

/** Tile edge in device pixels. */
export const TILE_PX = 512;
/** Cached tiles kept (each TILE_PX² × 4 bytes: 48 ≈ 48 MB), least recently drawn dropped first. */
export const MAX_TILES = 48;
/** Tiles rendering at once. */
export const TILE_CONCURRENCY = 3;

/** An item changed this long ago (and no gesture running) goes back into the tiles. */
export const SETTLE_MS = 400;
/** More items than this changing at once outside a gesture (theme switch, sync pull): redraw tiles, keep the DOM. */
export const BULK_CHANGE = 60;

/** Longest side of the picture thumbnails drawn into tiles. */
export const THUMB_PX = 512;
