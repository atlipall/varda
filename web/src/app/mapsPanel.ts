import type * as maplibregl from 'maplibre-gl';
import { contains, coverage, coverageText, elevationFor, filesText, hillshadingText, type MapInfo, type SetInfo } from '../storage/library';
import { changeChoices, clearStored, downloadMap, importElevation, importFiles, removeSet, requestPersistence, type ImportChoices, type Library } from '../storage/store';
import { HGT_STEP } from '../dem/hgt';
import { acceptDrops, extensions } from '../ui/drop';
import { editName } from '../ui/rename';
import { overlaySummary, type OverlayMap } from './overlayMap';
import { EYE_OFF, EYE_ON } from './listButtons';
import { agencyOf, PICKED, pickedLayer, searchLayers, serverLayers, type OgcLayer } from '../overlays/ogc';
import { OVERLAY_EXTENSIONS } from '../overlays/extensions';
import type { StoredOverlay } from '../overlays/store';

/** The free OpenStreetMap-based map of Iceland, through the download pass-through (web/download-worker). */
const FREE_MAP_URL = 'https://download.vardamaps.app/iceland.zip';
const FREE_MAP_NAME = 'Freizeitkarte Iceland (OpenStreetMap).img';

/** Copies one map into storage, with elevation files `hgt` as a new set; resolves to its id. */
type StoreMap = (hgt: File[], onProgress: (m: string) => void, opts: ImportChoices) => Promise<string>;

/** What the maps UI needs from the viewer (or, with no map open, from the start-up screen). */
export interface MapsHost {
  /** What's stored, read again. */
  library(): Promise<Library>;
  /** The map shown and the set its hillshading comes from (none: no map is open). */
  current(): { id: string; set: SetInfo | null } | null;
  /** The middle of the screen (none: no map is open). */
  center(): [number, number] | null;
  /** Shows map `id` here (keeping the view when it covers it); rejects with the reason it couldn't. */
  switchTo(id: string): Promise<void>;
  /** Draws the map shown again when its elevation set should change (a choice, a set added or
   *  removed; `without`: a set about to be removed). */
  refresh(without?: string): Promise<void>;
  /** Adds a map (`store` copies it and resolves to its id); the map shown, if any, stays. Rejects
   *  when it couldn't be added. */
  add(store: () => Promise<string>): Promise<void>;
  /** Removes a map (another one is shown when it was this one; none left: the empty panel). */
  removeMap(id: string): Promise<void>;
  /** Something stored changed (names, maps): labels elsewhere follow. */
  changed(lib: Library): void;
}

const LAYERS_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M3 12.5l9 5 9-5M3 16.5l9 5 9-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
const CLOSE_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const INFO_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="7.6" r="1.3" fill="currentColor"/><path d="M12 11v6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const BACK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const formatBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
export const resolutionText = (step: number) => (step > HGT_STEP ? '1″ (about 30 m)' : '3″ (about 90 m)');
const dateText = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** "this iPhone" where we can tell, else "this device". */
const device = () => (/iPhone/.test(navigator.userAgent) ? 'this iPhone' : /iPad/.test(navigator.userAgent) ? 'this iPad' : 'this device');
/** Opened from the Home Screen (where storage stays), not in a Safari tab. */
const onHomeScreen = () =>
  (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;

type El = HTMLElement;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string>> = {}, ...kids: Array<Node | string | null | false>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k) e.append(k);
  return e;
}

/** A row: name and a line under it, with something before (a tick) and after (chevron). */
function row(name: string, sub: Array<Node | string>, opts: { lead?: El; trail?: El; checked?: boolean } = {}): HTMLButtonElement {
  const checked = opts.checked === undefined ? {} : { role: 'radio', 'aria-checked': String(opts.checked) };
  return h('button', { type: 'button', class: 'row', ...checked },
    opts.lead ?? null,
    h('span', { class: 't' }, h('span', { class: 'n', text: name }), sub.length ? h('span', { class: 's' }, ...sub) : null),
    opts.trail ?? null);
}
const chev = () => h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' });
/** A label in the middle of a row's line ("… · covers this map"). */
const lower = (s: string) => s.replace(/^./, (x) => x.toLowerCase());
/** An overlay's colour dot. */
const swatch = (color: string) => h('span', { class: 'swatch', style: `background:${color}`, 'aria-hidden': 'true' });
const tick = () => h('span', { class: 'tick', 'aria-hidden': 'true', text: '✓' });
/** A download's size so far: "340 kB", "4.5 MB" (finer than formatBytes, which is for maps). */
const sizeText = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} kB` : `${(n / 1e6).toFixed(1)} MB`);
/** Where ogc.gis.is's layers are of use: a map reaching into Iceland (west, south, east, north). */
const ICELAND: [number, number, number, number] = [-24.6, 63.2, -13.4, 66.6];
/** Search results drawn at most (the rest are found by typing more). */
const MAX_FOUND = 50;

/** The map button, top right under ⋯: opens the Maps panel. */
export class MapsButton implements maplibregl.IControl {
  readonly container = h('div', { class: 'maplibregl-ctrl maplibregl-ctrl-group' });
  readonly button = h('button', { type: 'button', id: 'maps-button', class: 'maps-button', 'aria-label': 'Maps', title: 'Maps', 'aria-controls': 'maps-panel', 'aria-expanded': 'false', html: LAYERS_ICON });

  constructor() {
    this.container.append(this.button);
  }

  onAdd(): HTMLElement {
    return this.container;
  }

  onRemove(): void {
    this.container.remove();
  }
}

type View = { kind: 'list' } | { kind: 'map'; id: string; renaming?: boolean } | { kind: 'set'; id: string; renaming?: boolean } | { kind: 'overlay'; id: string } | { kind: 'ogc' };
type Tab = 'maps' | 'overlays';

/** The map ticked in the list and the elevation set ticked for it (null: none). Nothing is shown
 *  or saved until Apply. */
interface Pick {
  map: string;
  set: string | null;
}

/** With no map open: the panel is the whole screen (the first start, or a map that won't open). */
export interface Standalone {
  /** Why no map is open, shown under the title. */
  error?: string;
  /** The map that couldn't be opened. */
  failed?: string;
  /** Storage couldn't be read: only removing what's stored is offered. */
  unreadable?: boolean;
  /** Data is stored that doesn't make a map: offer to remove it. */
  leftovers?: boolean;
}

/** The Maps panel (the map button, Settings' map row), in two tabs. Maps: a map and its
 *  hillshading are ticked and shown with Apply; maps and elevation files are added, renamed and
 *  removed. Overlays: KML overlays shown or hidden at once, added and removed. Also the first
 *  screen, before there's a map (maps only). */
export class MapsUi {
  readonly mapsButton = new MapsButton();
  private readonly panel = document.getElementById('maps-panel')!;
  private view: View = { kind: 'list' };
  private lib: Library | null = null;
  /** `lib` as last read, to tell whether a read changed anything. */
  private libJson = '';
  /** The browser's storage figures, read when what's stored changes (not on every tap). */
  private estimate: StorageEstimate | null = null;
  private pick: Pick | null = null;
  private busy = false;
  /** The overlays, once the map is open (none on the first screen). */
  private overlays: OverlayMap | null = null;
  /** Get overlays (ogc.gis.is): what's typed in its search, the server's list once read (or why
   *  it couldn't be), and the layer downloading with how much has come. */
  private ogcQuery = '';
  private ogcAll: OgcLayer[] | null = null;
  private ogcError = '';
  private ogcLoading = false;
  private fetching: { id: string; bytes: number } | null = null;
  /** The tab shown; the panel opens on the one used last. */
  private tab: Tab = 'maps';
  private message = '';
  private messageIsError = false;

  constructor(private readonly host: MapsHost, private readonly standalone: Standalone | null = null) {
    this.panel.classList.toggle('standalone', !!standalone);
    this.mapsButton.button.onclick = () => this.showPanel(this.panel.hidden !== false);
    // Nothing behind the standalone panel to go back to.
    this.panel.addEventListener('keydown', (e) => e.key === 'Escape' && !this.standalone && this.showPanel(false));
    acceptDrops(this.panel, (files) => this.take(files), extensions('img', 'hgt', ...OVERLAY_EXTENSIONS));
    // Get overlays' buttons follow the connection.
    for (const e of ['online', 'offline']) window.addEventListener(e, () => this.drawOgc());
  }

  /** The overlays, listed in their own tab from now on. */
  attachOverlays(overlays: OverlayMap): void {
    this.overlays = overlays;
    // Only what shows the overlays is drawn again.
    overlays.onChange = () => (this.view.kind === 'overlay' || (this.view.kind === 'list' && this.tab === 'overlays')) && this.redraw();
    this.redraw();
  }

  /** Files picked with Add… or dropped on the panel. Overlays are added and shown. Maps: any
   *  elevation files given with them stored once, with the first, as a set the others also take
   *  where it covers them. Elevation files alone: added to the set shown or stored as a new one.
   *  Other files are named and left out. */
  private take(files: File[]): void {
    const img = extensions('img');
    const hgt = extensions('hgt');
    const overlay = extensions(...OVERLAY_EXTENSIONS);
    if (this.stillBusy()) return;
    const imgs = files.filter((f) => img(f.name));
    const hgts = files.filter((f) => hgt(f.name));
    const overlayFiles = this.overlays ? files.filter((f) => overlay(f.name)) : [];
    const kinds = this.overlays ? 'a map (.img), elevation files (.hgt) or an overlay (.kml, .kmz, a Shapefile)' : 'a map (.img file) or elevation files (.hgt)';
    const others = files.filter((f) => !imgs.includes(f) && !hgts.includes(f) && !overlayFiles.includes(f));
    if (others.length === files.length) return this.showError(`Choose ${kinds}.`);
    const left = others.map((f) => `“${f.name}” was left out: choose ${kinds}.`);
    const maps = imgs.length || hgts.length;
    this.tab = maps ? 'maps' : 'overlays';
    if (!maps) return this.addOverlays(overlayFiles, left);
    void (async () => {
      // Overlays first (quick); their result goes after the maps' own message.
      const extra = overlayFiles.length ? [(await this.importOverlays(overlayFiles)).text, ...left] : left;
      if (imgs.length) this.storeMaps(imgs.map((f) => ({ name: f.name, store: (hgt, onProgress, opts) => importFiles(f, hgt, onProgress, opts) })), hgts, extra);
      else this.addElevation(hgts, this.view.kind === 'set' ? this.view.id : null, extra);
    })();
  }

  /** Stores and shows overlays, then fits the last one on the map; `extra` goes after the message. */
  private addOverlays(files: File[], extra: string[]): void {
    let said = '';
    void this.act(async () => {
      const r = await this.importOverlays(files);
      if (!r.last) throw new Error(r.text);
      said = r.text;
      this.overlays!.zoomTo(r.last, this.panel);
    }, () => said, extra);
  }

  /** Stores overlays (busy meanwhile); says what was added and what couldn't be. */
  private async importOverlays(files: File[]): Promise<{ text: string; last: StoredOverlay | null }> {
    this.busy = true;
    try {
      this.progress(files.length > 1 ? `Adding ${files.length} overlays…` : 'Adding the overlay…');
      const { added, problems } = await this.overlays!.importFiles(files);
      const last = added[added.length - 1] ?? null;
      const what = added.length === 1 ? `“${last!.name}” (${overlaySummary(last!.counts)})` : `${added.length} overlays`;
      return { text: [added.length ? `Added ${what}.` : '', ...problems].filter(Boolean).join(' '), last };
    } catch (err) {
      return { text: err instanceof Error ? err.message : String(err), last: null };
    } finally {
      this.busy = false;
    }
  }

  private showError(text: string): void {
    this.message = text;
    this.messageIsError = true;
    this.redraw();
  }

  /** Reads the library again and draws the panel again if anything in it changed (a redraw for
   *  nothing would take the focus from a row or a name being typed). */
  async reload(opts: { force?: boolean; then?: (lib: Library) => void } = {}): Promise<Library> {
    const lib = await this.host.library();
    const json = JSON.stringify(lib);
    const same = json === this.libJson;
    this.lib = lib;
    this.libJson = json;
    if (!same) this.host.changed(lib); // labels elsewhere
    opts.then?.(lib);
    // A ticked map or set that's gone: back to what's shown.
    if (this.pick && !lib.maps.some((m) => m.id === this.pick!.map)) this.pick = null;
    if (this.pick?.set && !lib.sets.some((s) => s.id === this.pick!.set)) this.pick.set = this.effectiveId(this.pick.map);
    this.pick ??= this.shownPick();
    if (same && !opts.force) return lib;
    this.redraw();
    void this.readStorage();
    return lib;
  }

  /** Draws the panel again if it's open; a name being typed isn't drawn over. */
  private redraw(): void {
    if (!this.panel.hidden && !('renaming' in this.view && this.view.renaming)) this.renderPanel();
  }

  /** Opens (on `tab`, or the one used last) or closes the panel. */
  showPanel(open: boolean, tab: Tab = this.tab): void {
    this.panel.hidden = !open;
    this.mapsButton.button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    this.view = { kind: 'list' };
    this.tab = tab;
    this.message = '';
    this.pick = this.shownPick(); // ticks not applied last time are gone
    this.renderPanel();
    this.panel.querySelector<HTMLElement>('h2')?.focus();
    void this.reload();
  }

  /** The map shown and its hillshading, ticked (none when no map is open). */
  private shownPick(): Pick | null {
    const cur = this.cur;
    return cur.id ? { map: cur.id, set: cur.set?.id ?? null } : null;
  }

  /** The set map `id` draws from now (the map shown: the one it was drawn with). */
  private effective(id: string): SetInfo | null {
    const cur = this.cur;
    if (id === cur.id) return cur.set;
    const m = this.lib?.maps.find((x) => x.id === id);
    return m && this.lib ? elevationFor(m, this.lib.sets) : null;
  }

  private effectiveId(id: string): string | null {
    return this.effective(id)?.id ?? null;
  }

  /** Something ticked that isn't shown yet. */
  private get pending(): boolean {
    const p = this.pick;
    return !!p && (p.map !== this.cur.id || p.set !== this.effectiveId(p.map));
  }

  /** Says so (and is true) while a change is still running. */
  private stillBusy(): boolean {
    if (!this.busy) return false;
    this.progress('Wait until this has finished.');
    return true;
  }

  /** Runs a change: one at a time, its error shown in the panel, then everything read again and
   *  drawn (its message, at least). `after` sees what's stored after a change that worked and
   *  returns its message. */
  private async act(what: () => Promise<void>, after?: (lib: Library) => string | void, extra: string[] = []): Promise<void> {
    if (this.stillBusy()) return;
    this.busy = true;
    this.message = '';
    let ok = false;
    try {
      await what();
      ok = true;
      this.messageIsError = false;
    } catch (err) {
      this.message = err instanceof Error ? err.message : String(err);
      this.messageIsError = true;
    } finally {
      this.busy = false;
    }
    const then = (lib: Library) => {
      if (ok && after) this.message = after(lib) ?? '';
      if (extra.length) this.message = [this.message, ...extra].filter(Boolean).join(' ');
    };
    await this.reload({ force: true, then }).catch((err) => {
      console.warn('maps', err);
      this.redraw();
    });
  }

  private progress(text: string): void {
    this.message = text;
    this.messageIsError = false;
    const note = this.panel.querySelector('.status');
    if (note) note.textContent = text;
  }

  private head(title: string, id: string, onClose: () => void, back?: () => void, backTo = 'Maps'): El {
    // Nothing to close to when no map is open.
    const close = this.standalone ? null : h('button', { type: 'button', class: 'close', 'aria-label': 'Close', html: CLOSE_ICON });
    if (close) close.onclick = onClose;
    if (back) {
      const b = h('button', { type: 'button', class: 'back', html: BACK_ICON });
      b.append(backTo);
      b.onclick = back;
      return h('div', { class: 'tracks-head' }, b, close);
    }
    return h('div', { class: 'tracks-head' }, h('h2', { id, tabindex: '-1', text: title }), close);
  }

  private status(): El {
    return h('p', { class: `note status${this.messageIsError ? ' error' : ''}`, role: 'status', tabindex: '-1', text: this.message });
  }

  /** The map shown and its set (an id matching no map when none is open). */
  private get cur(): { id: string; set: SetInfo | null } {
    return this.host.current() ?? { id: '', set: null };
  }

  /** A row that ticks, with an ⓘ button for its details. */
  private choice(name: string, sub: Array<Node | string>, on: boolean, select: () => void, details: (() => void) | null, cls: string): El {
    const b = row(name, sub, { lead: tick(), checked: on });
    b.onclick = select;
    const info = details ? h('button', { type: 'button', class: 'info', 'aria-label': `Details for ${name}`, html: INFO_ICON }) : null;
    if (info) info.onclick = details;
    return h('div', { class: `split ${cls}` }, b, info);
  }

  // ---- the panel ----

  private renderPanel(): void {
    const v = this.view;
    const lib = this.lib;
    const close = () => this.showPanel(false);
    const back = () => {
      this.view = { kind: 'list' };
      this.message = '';
      this.renderPanel();
      this.panel.querySelector<HTMLElement>('h2')?.focus();
    };
    let out: Node[];
    if (!lib) out = [this.head('Maps', 'maps-title', close)];
    else if (v.kind === 'map') out = this.mapDetails(lib, v.id, !!v.renaming, close, back);
    else if (v.kind === 'set') out = this.setDetails(lib, v.id, !!v.renaming, close, back);
    else if (v.kind === 'overlay') out = this.overlayDetails(v.id, close, back);
    else if (v.kind === 'ogc') out = this.ogcList(close, back);
    else if (this.tabbed && this.tab === 'overlays') out = this.overlayList(close);
    else out = this.list(lib, close);
    this.panel.replaceChildren(...out);
  }

  private list(lib: Library, close: () => void): Node[] {
    const cur = this.cur;
    const pick = this.pick;
    const at = this.host.center();
    const out: Node[] = [this.head('Maps', 'maps-title', close)];
    if (this.tabbed) out.push(this.tabs());
    if (this.standalone?.error) out.push(h('p', { class: 'note error', role: 'alert', text: this.standalone.error }));
    if (this.standalone?.unreadable) {
      out.push(this.removeAll());
      return out;
    }
    const first = !lib.maps.length;
    if (first) out.push(h('p', { class: 'note intro', text: 'Add a Garmin map (.img file) from this device or iCloud Drive, with elevation files (.hgt) for hillshading if you have them. Everything is stored on this device only.' }));
    const maps = h('div', { role: 'radiogroup', 'aria-labelledby': 'maps-title' });
    if (lib.maps.length) out.push(maps);
    for (const m of lib.maps) {
      const on = m.id === pick?.map;
      const set = on ? lib.sets.find((s) => s.id === pick!.set) ?? null : this.effective(m.id);
      const sub: Array<Node | string> = [];
      if (m.id === cur.id) sub.push(h('span', { class: 'shown', text: 'Shown' }));
      sub.push(m.id === this.standalone?.failed ? "Couldn't be opened"
        : [formatBytes(m.bytes), lower(hillshadingText(set)), m.bounds && at && !contains(m.bounds, at) ? 'not where you are' : ''].filter(Boolean).join(' · '));
      maps.append(this.choice(m.name, sub, on, () => this.tickMap(m.id), () => this.go({ kind: 'map', id: m.id }), 'map-row'));
    }
    out.push(this.status());
    const ticked = lib.maps.find((m) => m.id === pick?.map);
    if (ticked) {
      out.push(h('h3', { id: 'hillshading-title', text: 'Hillshading' }));
      if (lib.sets.length) {
        const sets = h('div', { role: 'radiogroup', 'aria-labelledby': 'hillshading-title' });
        for (const s of lib.sets) {
          const sub = [formatBytes(s.bytes), ticked.bounds ? lower(coverageText(coverage(s, ticked.bounds))) : filesText(s.files.length)].join(' · ');
          sets.append(this.choice(s.name, [sub], s.id === pick!.set, () => this.tickSet(s.id), () => this.go({ kind: 'set', id: s.id }), 'set-row'));
        }
        sets.append(this.choice('None', [], pick!.set === null, () => this.tickSet(null), null, 'set-none'));
        out.push(sets);
      } else out.push(h('p', { class: 'note', text: 'Elevation files (.hgt) draw the hills’ shading and give heights along tracks.' }));
    }
    out.push(this.filesButton('+ Add…', 'maps-add', (files) => this.take(files), first ? 'big' : 'add'));
    out.push(h('p', { class: 'note', text: this.overlays ? 'Maps (.img), elevation files (.hgt) and overlays (.kml, .kmz, Shapefiles), one or several at a time.' : 'Maps (.img) and elevation files (.hgt), one or several at a time, from this device or iCloud Drive.' }));
    if (!lib.maps.some((m) => m.imgName === FREE_MAP_NAME)) {
      const download = h('button', { type: 'button', class: 'add', id: 'maps-download', text: 'Download the free map of Iceland' });
      download.onclick = () => this.download();
      out.push(download);
      if (first) out.push(h('p', { class: 'note', text: 'Made from OpenStreetMap: roads, trails, places and contour lines, with routing (Freizeitkarte, 255 MB). Keep the app open while it downloads.' }));
    }
    if (lib.maps.length || lib.sets.length) {
      const usage = h('div', { class: 'storage' });
      out.push(usage);
      this.showStorage(usage, lib);
    }
    if (this.standalone && !onHomeScreen()) out.push(h('p', { class: 'note', id: 'home-hint', text: 'Tip: add this app to your Home Screen first (Share → Add to Home Screen) so your maps stay stored.' }));
    if (this.standalone?.leftovers) out.push(this.removeAll());
    if (lib.maps.length) {
      const apply = h('button', { type: 'button', class: 'big', id: 'maps-apply', text: 'Apply' });
      apply.disabled = !this.pending;
      apply.onclick = () => this.apply();
      out.push(h('div', { class: 'apply' }, apply));
    }
    return out;
  }

  /** Tabs only over the map (the first screen has maps alone). */
  private get tabbed(): boolean {
    return !!this.overlays && !this.standalone;
  }

  private tabs(): El {
    const bar = h('div', { class: 'tabs segmented', role: 'tablist', 'aria-label': 'Maps or overlays' });
    for (const [tab, label] of [['maps', 'Maps'], ['overlays', 'Overlays']] as const) {
      const b = h('button', { type: 'button', role: 'tab', id: `maps-tab-${tab}`, 'aria-selected': String(this.tab === tab), text: label });
      b.onclick = () => {
        if (this.tab === tab) return;
        this.tab = tab;
        this.message = '';
        this.renderPanel();
        this.panel.querySelector<HTMLElement>(`#maps-tab-${tab}`)?.focus();
      };
      bar.append(b);
    }
    return bar;
  }

  /** The Overlays tab: each shown or hidden at once with a tap; ⓘ for its details. */
  private overlayList(close: () => void): Node[] {
    const overlays = this.overlays!;
    const out: Node[] = [this.head('Maps', 'maps-title', close), this.tabs()];
    if (overlays.loadError) out.push(h('p', { class: 'note error', role: 'alert', text: `The overlays couldn’t be read: ${overlays.loadError}` }));
    if (!overlays.all.length) out.push(h('p', { class: 'note intro', text: 'Draw extra areas, lines and places over the map from KML files, such as the drone no-fly zones in GPSmap.is’s OVERLAYS folder, or from Shapefiles, such as Óbyggðanefnd’s þjóðlendur.' }));
    const list = h('div', { class: 'overlay-list' });
    for (const o of overlays.all) {
      const b = row(o.name, [overlaySummary(o.counts)], { lead: swatch(o.color), trail: h('span', { class: 'eye', 'aria-hidden': 'true', html: o.visible ? EYE_ON : EYE_OFF }) });
      b.id = `overlay-${o.id}`;
      b.setAttribute('aria-pressed', String(o.visible));
      b.setAttribute('aria-label', `${o.name}, ${overlaySummary(o.counts)}: ${o.visible ? 'shown' : 'hidden'}`);
      b.onclick = () => this.showOverlay(o, !o.visible);
      const info = h('button', { type: 'button', class: 'info', 'aria-label': `Details for ${o.name}`, html: INFO_ICON });
      info.onclick = () => this.go({ kind: 'overlay', id: o.id });
      list.append(h('div', { class: `split overlay-row${o.visible ? '' : ' hidden-overlay'}` }, b, info));
    }
    if (overlays.all.length) out.push(list);
    out.push(this.status());
    out.push(this.filesButton('+ Add…', 'maps-add', (files) => this.take(files), 'add'));
    const ogc = this.showsIceland();
    if (ogc) {
      const get = h('button', { type: 'button', class: 'add', id: 'ogc-open', text: 'Get overlays from ogc.gis.is…' });
      get.onclick = () => this.go({ kind: 'ogc' });
      out.push(get);
    }
    out.push(h('p', { class: 'note', text: 'Overlays (.kml, .kmz), such as GPSmap.is’s OVERLAYS folder, and Shapefiles: a .zip, or the .shp, .dbf and .prj together. Maps and elevation files go to the Maps tab.' }));
    if (ogc) out.push(h('p', { class: 'note', text: 'Or ready-made ones from Iceland’s public map server: huts, rest stops, crevasses, hazard zones and more. Getting them needs a connection; they work offline after.' }));
    return out;
  }

  /** Whether the map shown reaches into Iceland (ogc.gis.is's layers are of use there only). */
  private showsIceland(): boolean {
    const b = this.lib?.maps.find((m) => m.id === this.cur.id)?.bounds;
    const [w, s, e, n] = ICELAND;
    return !!b && b[0] < e && b[2] > w && b[1] < n && b[3] > s;
  }

  /** Get overlays: the picked layers by group, or what the search finds among all the server's. */
  private ogcList(close: () => void, back: () => void): Node[] {
    const out: Node[] = [this.head('', '', close, back, 'Overlays')];
    out.push(h('h2', { class: 'title', tabindex: '-1', id: 'maps-title', text: 'Get overlays' }));
    const search = h('input', { type: 'search', id: 'ogc-search', class: 'ogc-search', placeholder: 'Search all layers', 'aria-label': 'Search all layers on ogc.gis.is', autocomplete: 'off', enterkeyhint: 'search' }) as HTMLInputElement;
    search.value = this.ogcQuery;
    search.oninput = () => {
      this.ogcQuery = search.value;
      if (this.ogcError && navigator.onLine) this.ogcError = ''; // typing again tries the server again
      this.drawOgc();
    };
    const offline = h('p', { class: 'note offline', role: 'status', text: 'No connection. Overlays you already have still work; connect to get more.' });
    const results = h('div', { class: 'ogc-results' });
    out.push(offline, search, this.status(), results);
    out.push(h('p', { class: 'note', text: 'From ogc.gis.is, Iceland’s public map server, run by Náttúrufræðistofnun for many agencies. What you get is kept on this device.' }));
    this.drawOgc(results, offline);
    return out;
  }

  /** Draws Get overlays' list again (not the search field, which keeps its focus), its status and
   *  whether it's offline; `into`/`offline` while the screen is being built, before it's shown. */
  private drawOgc(into = this.panel.querySelector<HTMLElement>('.ogc-results'), offline = this.panel.querySelector<HTMLElement>('.note.offline')): void {
    if (!into || this.view.kind !== 'ogc') return;
    if (offline) offline.hidden = navigator.onLine;
    const status = into.isConnected ? this.panel.querySelector('.status') : null;
    if (status) {
      status.textContent = this.message;
      status.classList.toggle('error', this.messageIsError);
    }
    const q = this.ogcQuery.trim();
    if (!q) {
      into.replaceChildren(...PICKED.flatMap((g) => [h('h3', { text: g.group }), h('div', { class: 'ogc-group' }, ...g.layers.map((l) => this.ogcRow(l, l.agency)))]));
      return;
    }
    if (!this.ogcAll) {
      into.replaceChildren(h('p', { class: `note${this.ogcError ? ' error' : ''}`, text: this.ogcError || 'Reading the list of layers from ogc.gis.is…' }));
      if (this.ogcError || this.ogcLoading) return;
      this.ogcLoading = true;
      void serverLayers()
        .then((all) => (this.ogcAll = all))
        .catch((err) => (this.ogcError = `The list couldn’t be read: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          this.ogcLoading = false;
          this.drawOgc();
        });
      return;
    }
    const found = searchLayers(this.ogcAll, q);
    const of = `${found.length.toLocaleString('en')} of ${this.ogcAll.length.toLocaleString('en')} layers, by the server’s own names.`;
    const count = found.length === 0 ? `No layer has “${q}” in its name.` : found.length > MAX_FOUND ? `${of} Showing the first ${MAX_FOUND}: type more to narrow it.` : of;
    into.replaceChildren(h('p', { class: 'note', text: count }), h('div', { class: 'ogc-group' }, ...found.slice(0, MAX_FOUND).map((l) => this.ogcRow(l, `${l.agency} · ${l.id.split(':')[1]}`))));
  }

  /** A layer with Get, how far its download has come, or ✓ Added. */
  private ogcRow(l: OgcLayer, sub: string): El {
    const have = this.overlays?.fromLayer(l.id);
    let action: El;
    if (have) action = h('span', { class: 'got', text: '✓ Added' });
    else if (this.fetching?.id === l.id) action = h('span', { class: 'got busy', text: this.fetching.bytes ? sizeText(this.fetching.bytes) : 'Starting…' });
    else {
      const b = h('button', { type: 'button', class: 'get', text: 'Get', 'aria-label': `Get ${l.title}` }) as HTMLButtonElement;
      b.disabled = !navigator.onLine;
      b.onclick = () => void this.getLayer(l);
      action = b;
    }
    const text = h('div', { class: 'row static' }, h('span', { class: 't' }, h('span', { class: 'n', text: l.title }), h('span', { class: 's', text: l.big ? `${sub} · a big download` : sub })));
    return h('div', { class: 'split ogc-row', 'data-layer': l.id }, text, action);
  }

  /** Downloads a layer and adds it, shown; the list stays open for more. */
  private async getLayer(found: OgcLayer): Promise<void> {
    // Found by the search or picked, it's the same layer with the same name.
    const l = pickedLayer(found.id) ?? found;
    if (this.fetching || this.busy) {
      this.progress('Wait until this download has finished.');
      return;
    }
    this.fetching = { id: l.id, bytes: 0 };
    this.message = `Downloading “${l.title}”…`;
    this.messageIsError = false;
    this.drawOgc();
    const progress = (n: number) => {
      this.fetching = { id: l.id, bytes: n };
      const busy = this.panel.querySelector(`[data-layer="${CSS.escape(l.id)}"] .busy`);
      if (busy) busy.textContent = sizeText(n);
    };
    try {
      const o = await this.overlays!.download(l, progress);
      this.message = `Added “${o.name}” (${overlaySummary(o.counts)}). It works offline now.`;
    } catch (err) {
      this.message = `“${l.title}” couldn’t be added: ${err instanceof Error ? err.message : String(err)}`;
      this.messageIsError = true;
    } finally {
      this.fetching = null;
    }
    if (this.view.kind !== 'ogc') return this.redraw(); // left meanwhile: the message shows where it is
    this.drawOgc();
    // The Get button tapped is gone: the message is read out instead.
    this.panel.querySelector<HTMLElement>('.status')?.focus();
  }

  private showOverlay(o: StoredOverlay, visible: boolean): void {
    this.message = '';
    const p = this.overlays!.setVisible(o, visible); // draws the list again at once
    this.panel.querySelector<HTMLElement>(`#overlay-${CSS.escape(o.id)}`)?.focus();
    p.catch((err) => this.showError(err instanceof Error ? err.message : String(err)));
  }

  private overlayDetails(id: string, close: () => void, back: () => void): Node[] {
    const o = this.overlays?.all.find((x) => x.id === id);
    const out: Node[] = [this.head('', '', close, back, 'Overlays')];
    if (!o) return [...out, h('p', { class: 'note', text: 'This overlay is no longer stored.' })];
    out.push(h('h2', { class: 'title', tabindex: '-1', id: 'maps-title' }, swatch(o.color), o.name));
    out.push(h('p', { class: 'note', text: [overlaySummary(o.counts), `added ${dateText(o.added)}`, o.visible ? 'shown' : 'hidden'].join(' · ') }));
    const source = o.source;
    let update: El | null = null;
    if (source) {
      out.push(h('p', { class: 'note', text: `From ogc.gis.is · ${agencyOf(source.ogc)} · downloaded ${dateText(source.downloaded)}` }));
      update = h('button', { type: 'button', class: 'item link', id: 'overlay-update', text: 'Update from ogc.gis.is' });
      let before = o.counts;
      update.onclick = () => void this.act(async () => {
        this.progress('Downloading it again…');
        before = await this.overlays!.update(o, (n) => this.progress(`Downloading it again… ${sizeText(n)}`));
      }, () => {
        const now = overlaySummary(o.counts);
        const was = overlaySummary(before);
        return now === was ? `Updated: ${now}, as before.` : `Updated: ${now} (was ${was}).`;
      });
    }
    const where = h('button', { type: 'button', class: 'item link', id: 'overlay-where', text: 'Show where it is' });
    where.onclick = () => {
      if (!o.visible) this.showOverlay(o, true);
      this.showPanel(false);
      this.overlays!.zoomTo(o, this.panel);
    };
    const remove = h('button', { type: 'button', class: 'item danger', id: 'overlay-remove', text: `Remove from ${device()}` });
    remove.onclick = () => {
      if (!confirm(`Remove “${o.name}” from ${device()}? ${o.source ? 'You can get it from ogc.gis.is again.' : 'You will need the file to add it again.'}`)) return;
      void this.act(async () => {
        await this.overlays!.remove(o.id);
        this.view = { kind: 'list' };
      }, () => `Removed “${o.name}”.`);
    };
    if (o.legend) {
      const title = 'What the colours mean';
      out.push(h('h3', { text: title }), h('ul', { class: 'legend', 'aria-label': title }, ...o.legend.items.map((i) => h('li', {}, swatch(i.color), i.value))));
    }
    out.push(...(update ? [update] : []), where, remove, this.status());
    return out;
  }

  /** Ticks a map, with the hillshading it has now. */
  private tickMap(id: string): void {
    this.pick = { map: id, set: this.effectiveId(id) };
    this.message = '';
    this.renderPanel();
  }

  /** Ticks a set for the ticked map; the ticked one again: none. */
  private tickSet(id: string | null): void {
    if (!this.pick) return;
    this.pick.set = this.pick.set === id ? null : id;
    this.message = '';
    this.renderPanel();
  }

  /** Shows the ticked map with the ticked hillshading, saved as that map's choice, and closes. */
  private apply(): void {
    const p = this.pick;
    if (!p || !this.pending) return;
    void this.act(async () => {
      // Saved only when it isn't what the map's choice gives already (an automatic choice stays
      // automatic, following elevation files added later).
      const m = this.lib?.maps.find((x) => x.id === p.map);
      const stored = m && this.lib ? elevationFor(m, this.lib.sets)?.id ?? null : null;
      if (p.set !== stored) await changeChoices((c) => void ((c.maps[p.map] ??= {}).elevation = p.set));
      if (p.map !== this.cur.id) await this.host.switchTo(p.map); // standalone: the page starts again with it
      else await this.host.refresh();
      if (!this.standalone) this.showPanel(false);
    });
  }

  /** Removes everything stored (data that doesn't make a map, or storage that can't be read). */
  private removeAll(): El {
    const remove = h('button', { type: 'button', class: 'item danger', id: 'remove-stored', text: 'Remove stored data' });
    remove.onclick = () => {
      if (!confirm(`Remove the stored maps and elevation files from ${device()}? You will need the files to add them again.`)) return;
      void this.act(async () => {
        await clearStored();
        location.reload();
      });
    };
    return h('div', {}, remove, this.status());
  }

  /** Adds maps one after another (never side by side: the iPhone's memory) in one `host.add`, so
   *  the map shown is closed and opened again once. One that fails is named and the rest still
   *  added; elevation files `hgt` go with the first one added. The last one added is ticked. */
  private storeMaps(jobs: { name: string; store: StoreMap }[], hgt: File[] = [], extra: string[] = []): void {
    const ids: string[] = [];
    const failed: string[] = [];
    void this.act(async () => {
      await requestPersistence().catch(() => false); // best effort: never block an import on it
      await this.host.add(async () => {
        for (const [i, job] of jobs.entries()) {
          const step = jobs.length > 1 ? `Map ${i + 1} of ${jobs.length} · ` : '';
          try {
            ids.push(await job.store(ids.length ? [] : hgt, (m) => this.progress(step + m), { current: false }));
          } catch (err) {
            if (jobs.length === 1) throw err;
            failed.push(`“${job.name}” couldn’t be added: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (!ids.length) throw new Error(failed.join(' '));
        return ids[ids.length - 1];
      });
      this.view = { kind: 'list' };
    }, (lib) => {
      const id = ids[ids.length - 1];
      this.pick = { map: id, set: this.effectiveId(id) };
      const added = ids.length === 1 ? `Added “${lib.maps.find((m) => m.id === id)?.name ?? 'the map'}”.` : `Added ${ids.length} maps.`;
      return [added, ...failed].join(' ');
    }, extra);
  }

  private download(): void {
    if (this.stillBusy()) return;
    if (!navigator.onLine) {
      this.showError('You are offline. Connect to the internet to download the map.');
      return;
    }
    this.storeMaps([{ name: FREE_MAP_NAME, store: (_hgt, onProgress, opts) => downloadMap(FREE_MAP_URL, FREE_MAP_NAME, onProgress, opts) }]);
  }

  private go(view: View): void {
    this.view = view;
    this.message = '';
    this.renderPanel();
    this.panel.querySelector<HTMLElement>('.title')?.focus();
  }

  private async readStorage(): Promise<void> {
    this.estimate = (await navigator.storage?.estimate?.().catch(() => null)) ?? null;
    const into = this.panel.querySelector<HTMLElement>('.storage');
    if (into && this.lib) this.showStorage(into, this.lib);
  }

  private showStorage(into: El, lib: Library): void {
    const est = this.estimate;
    if (!est?.quota || est.usage == null) return;
    const mapBytes = lib.maps.reduce((n, m) => n + m.bytes, 0);
    const setBytes = lib.sets.reduce((n, s) => n + s.bytes, 0);
    const pct = (n: number) => `${Math.min(100, (n / est.quota!) * 100).toFixed(1)}%`;
    into.replaceChildren(
      h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: `width:${pct(mapBytes)};background:var(--accent)` }), h('i', { style: `width:${pct(setBytes)};background:#7b93c6` })),
      h('p', { class: 'note', text: `${formatBytes(est.usage)} used on ${device()} · about ${formatBytes(Math.max(0, est.quota - est.usage))} free for the app` }),
    );
  }

  /** A button that picks files and hands them on (a hidden input each, so iOS shows its picker). */
  private filesButton(label: string, id: string, take: (files: File[]) => void, cls = 'item link'): El {
    const input = h('input', { type: 'file', multiple: '', hidden: '', id: `${id}-input` });
    const b = h('button', { type: 'button', class: cls, id, text: label });
    b.onclick = () => this.stillBusy() || input.click();
    input.onchange = () => {
      const files = [...(input.files ?? [])];
      input.value = '';
      if (files.length) take(files);
    };
    return h('div', {}, b, input);
  }

  /** Stores elevation files as a new set (ticked when it covers the ticked map) or adds them to set
   *  `into`. */
  private addElevation(files: File[], into: string | null, extra: string[] = []): void {
    let id = '';
    void this.act(async () => {
      id = await importElevation(files, into, (m) => this.progress(m));
      // An added-to set has new files: the map shown draws them.
      if (into) await this.host.refresh();
    }, (lib) => {
      if (into) return 'Elevation files added.';
      const s = lib.sets.find((x) => x.id === id);
      const m = lib.maps.find((x) => x.id === this.pick?.map);
      if (this.pick && s && m?.bounds && coverage(s, m.bounds) > 0) this.pick.set = id;
      return 'Elevation files stored.';
    }, extra);
  }

  /** The name field for a map or an elevation set (an unchanged name or Escape cancels). */
  private renameForm(current: string, save: (name: string) => Promise<void>, cancel: () => void): El {
    const box = h('div', { class: 'rename' });
    editName(box, current, (name) => void save(name), cancel);
    // editName focuses the field, which only takes once it's on the page.
    setTimeout(() => {
      const input = box.querySelector('input');
      input?.focus();
      input?.select();
    }, 0);
    return box;
  }

  private mapDetails(lib: Library, id: string, renaming: boolean, close: () => void, back: () => void): Node[] {
    const m = lib.maps.find((x) => x.id === id);
    if (!m) return [this.head('Maps', 'maps-title', close, back), h('p', { class: 'note', text: 'This map is no longer stored.' })];
    const set = this.effective(m.id);
    const out: Node[] = [this.head('', '', close, back)];
    if (renaming) {
      out.push(this.renameForm(m.name, (name) => this.act(async () => {
        await changeChoices((c) => void ((c.maps[m.id] ??= {}).name = name));
        this.view = { kind: 'map', id };
      }), () => this.go({ kind: 'map', id })));
    } else out.push(h('h2', { class: 'title', tabindex: '-1', id: 'maps-title', text: m.name }));
    out.push(h('p', { class: 'note', text: [m.imgName, formatBytes(m.bytes), m.added ? `added ${dateText(m.added)}` : ''].filter(Boolean).join(' · ') }));
    out.push(h('p', { class: 'note', text: `${hillshadingText(set)}${m.id === this.cur.id ? ' · shown now' : ''}` }));
    const rename = h('button', { type: 'button', class: 'item', id: 'map-rename', text: 'Rename' });
    rename.onclick = () => this.go({ kind: 'map', id, renaming: true });
    const remove = h('button', { type: 'button', class: 'item danger', id: 'map-remove', text: `Remove from ${device()}` });
    remove.onclick = () => {
      const last = lib.maps.length === 1;
      if (!confirm(`Remove “${m.name}” from ${device()}?${last ? ' It is the only map stored.' : ''} You will need the map file to add it again.`)) return;
      void this.act(async () => {
        await this.host.removeMap(m.id);
        this.view = { kind: 'list' };
      });
    };
    rename.style.marginTop = '10px';
    out.push(rename, remove, this.status());
    return out;
  }

  private setDetails(lib: Library, id: string, renaming: boolean, close: () => void, back: () => void): Node[] {
    const s = lib.sets.find((x) => x.id === id);
    if (!s) return [this.head('Maps', 'maps-title', close, back), h('p', { class: 'note', text: 'These elevation files are no longer stored.' })];
    const cur = this.cur;
    const users = lib.maps.filter((m) => this.effective(m.id)?.id === s.id);
    const out: Node[] = [this.head('', '', close, back)];
    if (renaming) {
      out.push(this.renameForm(s.name, (name) => this.act(async () => {
        await changeChoices((c) => void ((c.sets[s.id] ??= {}).name = name));
        this.view = { kind: 'set', id };
      }), () => this.go({ kind: 'set', id })));
    } else out.push(h('h2', { class: 'title', tabindex: '-1', id: 'maps-title', text: s.name }));
    out.push(h('p', { class: 'note', text: `${filesText(s.files.length)} · ${resolutionText(s.step)} · ${formatBytes(s.bytes)}` }));
    out.push(coverSketch(s, lib.maps.find((m) => m.id === cur.id)?.bounds ?? null), h('p', { class: 'note', text: 'Where the files have elevation (dashed: the map shown)' }));
    out.push(h('h3', { text: 'Used by' }));
    if (!users.length) out.push(h('p', { class: 'note', text: 'No map uses these files now.' }));
    for (const m of users) {
      const r = row(m.name, [], { trail: chev() });
      r.onclick = () => this.go({ kind: 'map', id: m.id });
      out.push(r);
    }
    out.push(this.filesButton('Add more files to this set', 'set-add-files', (files) => this.addElevation(files, s.id)));
    const rename = h('button', { type: 'button', class: 'item', id: 'set-rename', text: 'Rename' });
    rename.onclick = () => this.go({ kind: 'set', id, renaming: true });
    const remove = h('button', { type: 'button', class: 'item danger', id: 'set-remove', text: `Remove from ${device()}` });
    remove.onclick = () => {
      if (!confirm(`Remove “${s.name}” from ${device()}?${users.length ? ' Maps that use it will be drawn without hillshading.' : ''}`)) return;
      void this.act(async () => {
        // The map shown lets go of the files first.
        await this.host.refresh(s.id);
        await removeSet(s.id);
        await this.host.refresh();
        this.view = { kind: 'list' };
      });
    };
    out.push(rename, remove);
    if (users.length) out.push(h('p', { class: 'note', text: 'Maps that use it will be drawn without hillshading.' }));
    out.push(this.status());
    return out;
  }
}

/** The set's 1° squares, with the map shown's area dashed over them. */
function coverSketch(s: SetInfo, map: [number, number, number, number] | null): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const souths = s.squares.map((q) => q.south);
  const wests = s.squares.map((q) => q.west);
  let [w, so, e, n] = [Math.min(...wests), Math.min(...souths), Math.max(...wests) + 1, Math.max(...souths) + 1];
  if (map) [w, so, e, n] = [Math.min(w, Math.floor(map[0])), Math.min(so, Math.floor(map[1])), Math.max(e, Math.ceil(map[2])), Math.max(n, Math.ceil(map[3]))];
  // Degrees of longitude drawn narrower by the latitude, as on the map.
  const k = Math.cos((((so + n) / 2) * Math.PI) / 180);
  const pad = 0.3;
  const W = (e - w) * k + 2 * pad;
  const H = n - so + 2 * pad;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'cover');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${s.squares.length} squares of one degree`);
  const x = (lon: number) => pad + (lon - w) * k;
  const y = (lat: number) => pad + (n - lat);
  for (const q of s.squares) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', String(x(q.west)));
    r.setAttribute('y', String(y(q.south + 1)));
    r.setAttribute('width', String(k));
    r.setAttribute('height', '1');
    r.setAttribute('fill', '#1d3f8f33');
    r.setAttribute('stroke', '#1d3f8f');
    r.setAttribute('stroke-width', String(H / 160));
    svg.append(r);
  }
  if (map) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', String(x(map[0])));
    r.setAttribute('y', String(y(map[3])));
    r.setAttribute('width', String((map[2] - map[0]) * k));
    r.setAttribute('height', String(map[3] - map[1]));
    r.setAttribute('fill', 'none');
    r.setAttribute('stroke', '#1d2a38');
    r.setAttribute('stroke-width', String(H / 90));
    r.setAttribute('stroke-dasharray', `${H / 30} ${H / 50}`);
    svg.append(r);
  }
  return svg;
}
