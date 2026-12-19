import { App, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, normalizePath } from "obsidian";
import { EditorView } from "@codemirror/view";
import { drawCard } from "./card";
import { livePreviewExtension, refreshCards } from "./livePreview";
import { readingViewProcessor } from "./readingView";
import { DEFAULT_SETTINGS, LinkCardSettings } from "./settings";
import { CacheEntry, MetaStore, defaultTransport } from "./store";
import { THUMB_NAME, ThumbFiles, canvasShrinker } from "./thumbs";
import { extractCanvasUrls, extractCardUrls } from "./urls";

export default class PrivateLinkCards extends Plugin {
  settings!: LinkCardSettings;
  store!: MetaStore;

  async onload() {
    await this.loadSettings();

    this.store = new MetaStore(
      () => this.settings,
      () => this.readCache(),
      (data) => this.writeCache(data),
      (el) => drawCard(this.store, el),
      defaultTransport(),
      this.thumbFiles(),
      canvasShrinker,
    );
    await this.store.init();

    this.registerMarkdownPostProcessor(readingViewProcessor(this.store, () => this.settings.showInReadingView));
    this.registerEditorExtension(livePreviewExtension(this.store, () => this.settings.showInLivePreview));

    this.addCommand({
      id: "clear-cache",
      name: "Clear saved link previews",
      callback: async () => {
        await this.store.clear();
        this.refreshAll();
        new Notice("Saved link previews cleared.");
      },
    });

    this.addCommand({
      id: "remove-unused-previews",
      name: "Remove unused link previews",
      callback: () => this.removeUnused(),
    });

    this.addSettingTab(new LinkCardSettingTab(this.app, this));
    this.app.workspace.onLayoutReady(() => this.refreshAll());
  }

  onunload() {
    void this.store?.flush();
    // Obsidian removes our editor extension and post processor; re-render so plain links come back at once.
    this.refreshAll();
  }

  private get cachePath() {
    return normalizePath(`${this.manifest.dir}/cache.json`);
  }

  /**
   * Reads every note (and the text cards of every canvas) and collects the links that are shown as
   * cards. Read-only: uses Obsidian's cached reads and never writes to a note. Returns null if the
   * vault has no notes, so nothing is cleaned by mistake.
   */
  private async collectUsedLinks(): Promise<Set<string> | null> {
    const notes = this.app.vault.getMarkdownFiles();
    if (notes.length === 0) return null;
    const used = new Set<string>();
    let i = 0;
    for (const f of notes) {
      extractCardUrls(await this.app.vault.cachedRead(f)).forEach((u) => used.add(u));
      if (++i % 50 === 0) await new Promise((r) => window.setTimeout(r, 0)); // stay responsive in big vaults
    }
    for (const f of this.app.vault.getFiles()) {
      if (f.extension === "canvas") extractCanvasUrls(await this.app.vault.cachedRead(f)).forEach((u) => used.add(u));
    }
    return used;
  }

  /** Manual cleanup (settings button or command): deletes previews and thumbnails of links no note uses. */
  async removeUnused(): Promise<number> {
    const used = await this.collectUsedLinks();
    if (!used) {
      new Notice("No notes found, so nothing was removed.");
      return 0;
    }
    const removed = this.store.removeUnused(used);
    new Notice(removed ? `Removed ${removed} unused link preview${removed === 1 ? "" : "s"}.` : "No unused link previews.");
    return removed;
  }

  private get thumbDir() {
    return normalizePath(`${this.manifest.dir}/thumbnails`);
  }

  /** Only names the plugin made (a hash + extension) can ever become a path. */
  private thumbPath(name: string) {
    if (!THUMB_NAME.test(name)) throw new Error("Bad thumbnail name");
    return normalizePath(`${this.thumbDir}/${name}`);
  }

  /** Thumbnail files live in .obsidian/plugins/private-link-cards/thumbnails/, never beside your notes. */
  private thumbFiles(): ThumbFiles {
    return {
      write: async (name, bytes) => {
        if (!(await this.app.vault.adapter.exists(this.thumbDir))) await this.app.vault.adapter.mkdir(this.thumbDir);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        await this.app.vault.adapter.writeBinary(this.thumbPath(name), buf);
      },
      remove: async (name) => {
        if (await this.app.vault.adapter.exists(this.thumbPath(name))) await this.app.vault.adapter.remove(this.thumbPath(name));
      },
      clear: async () => {
        if (await this.app.vault.adapter.exists(this.thumbDir)) await this.app.vault.adapter.rmdir(this.thumbDir, true);
      },
      url: (name) => this.app.vault.adapter.getResourcePath(this.thumbPath(name)),
    };
  }

  private async readCache(): Promise<Record<string, CacheEntry> | null> {
    try {
      if (!(await this.app.vault.adapter.exists(this.cachePath))) return null;
      const parsed: unknown = JSON.parse(await this.app.vault.adapter.read(this.cachePath));
      return parsed && typeof parsed === "object" ? (parsed as Record<string, CacheEntry>) : null;
    } catch {
      return null;
    }
  }

  private async writeCache(data: Record<string, CacheEntry>) {
    // Lives in .obsidian/plugins/private-link-cards/, never next to your notes.
    await this.app.vault.adapter.write(this.cachePath, JSON.stringify(data));
  }

  async loadSettings() {
    const loaded: unknown = await this.loadData();
    const saved: Record<string, unknown> = loaded && typeof loaded === "object" ? (loaded as Record<string, unknown>) : {};
    // Only known keys are kept, with the right type; anything else in data.json is ignored.
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      if (k in saved && typeof saved[k] === typeof v) merged[k] = saved[k];
    }
    this.settings = merged as unknown as LinkCardSettings;
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.refreshAll();
  }

  /** Redraw every open note so new settings apply. Touches views only, never files. */
  refreshAll() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      view.previewMode?.rerender(true);
      // @ts-expect-error: editor.cm is the CodeMirror 6 view; it is not in the public typings.
      const cm = view.editor?.cm as EditorView | undefined;
      cm?.dispatch({ effects: refreshCards.of(null) });
    });
  }
}

class LinkCardSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: PrivateLinkCards) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = async () => this.plugin.saveSettings();
    containerEl.empty();

    containerEl.createEl("p", {
      text:
        "Cards are drawn on screen only. Your Markdown files are never changed, so turning this plugin off " +
        "leaves your notes exactly as you wrote them.",
      cls: "setting-item-description",
    });

    new Setting(containerEl).setName("Display").setHeading();
    new Setting(containerEl)
      .setName("Cards in reading view")
      .addToggle((t) => t.setValue(s.showInReadingView).onChange(async (v) => { s.showInReadingView = v; await save(); }));
    new Setting(containerEl)
      .setName("Cards in live preview")
      .setDesc("To edit a link, hover its card and click the </> button in the corner (as with callouts), or move onto its line with the arrow keys.")
      .addToggle((t) => t.setValue(s.showInLivePreview).onChange(async (v) => { s.showInLivePreview = v; await save(); }));

    new Setting(containerEl).setName("Privacy").setHeading();
    new Setting(containerEl)
      .setName("Fetch link previews")
      .setDesc(
        "Each link's page is fetched once, the first time its card appears, and the preview is saved. " +
        "Opening a note again never fetches. A failed fetch is tried once more after Obsidian restarts. " +
        "Turn this off to stop all network access; cards then show the address only.",
      )
      .addToggle((t) => t.setValue(s.fetchPreviews).onChange(async (v) => { s.fetchPreviews = v; await save(); this.display(); }));

    const online = s.fetchPreviews;
    new Setting(containerEl)
      .setName("Thumbnails")
      .setDesc("Show the thumbnail a page advertises. It is downloaded once, usually from a second server such as a CDN, and saved. SVG is never loaded.")
      .setDisabled(!online)
      .addToggle((t) => t.setValue(s.loadImages).setDisabled(!online).onChange(async (v) => { s.loadImages = v; await save(); }));
    new Setting(containerEl)
      .setName("Remove tracking parameters")
      .setDesc("Strips utm_*, fbclid, gclid and similar from the address that is fetched. Your note keeps the original link.")
      .setDisabled(!online)
      .addToggle((t) => t.setValue(s.stripTracking).setDisabled(!online).onChange(async (v) => { s.stripTracking = v; await save(); }));
    new Setting(containerEl)
      .setName("Extra parameters to remove")
      .setDesc("Comma separated.")
      .addText((t) => t.setValue(s.extraTrackingParams).setDisabled(!online).onChange(async (v) => { s.extraTrackingParams = v; await this.plugin.saveData(s); }));
    new Setting(containerEl)
      .setName("Skip links that look private")
      .setDesc("Never fetch links with tokens or signatures, or links that reset, confirm, unsubscribe or log in. Opening those could leak a secret or trigger the action.")
      .addToggle((t) => t.setValue(s.skipSensitive).setDisabled(!online).onChange(async (v) => { s.skipSensitive = v; await save(); }));
    new Setting(containerEl)
      .setName("Allow unencrypted http:// pages")
      .setDesc("Off by default. Only https:// pages are fetched otherwise.")
      .addToggle((t) => t.setValue(s.allowHttp).setDisabled(!online).onChange(async (v) => { s.allowHttp = v; await save(); }));
    new Setting(containerEl)
      .setName("Only fetch these sites")
      .setDesc("One domain per line, for example github.com. Leave empty to allow any public site.")
      .addTextArea((t) => t.setValue(s.allowedDomains).setDisabled(!online).onChange(async (v) => { s.allowedDomains = v; await this.plugin.saveData(s); }));
    new Setting(containerEl)
      .setName("Never fetch these sites")
      .setDesc("One domain per line. Cards for them still show, without a preview.")
      .addTextArea((t) => t.setValue(s.blockedDomains).setDisabled(!online).onChange(async (v) => { s.blockedDomains = v; await this.plugin.saveData(s); }));

    new Setting(containerEl).setName("Saved previews").setHeading();
    new Setting(containerEl)
      .setName("Clear saved previews")
      .setDesc(`${this.plugin.store.count()} saved. They are stored in this plugin's folder inside ${this.app.vault.configDir}, never in your notes.`)
      .addButton((b) =>
        b.setButtonText("Clear").onClick(async () => {
          await this.plugin.store.clear();
          this.plugin.refreshAll();
          this.display();
        }),
      );
    new Setting(containerEl)
      .setName("Remove unused link previews")
      .setDesc("Reads your notes and canvases (without changing them) and deletes the saved preview and thumbnail of every link that no longer appears in any of them. Runs only when you press the button.")
      .addButton((b) =>
        b.setButtonText("Remove unused").onClick(async () => {
          b.setDisabled(true);
          try {
            await this.plugin.removeUnused();
          } finally {
            b.setDisabled(false);
            this.display();
          }
        }),
      );
  }

  hide() {
    this.plugin.refreshAll(); // apply text-field changes once the settings window closes
  }
}
