export interface LinkCardSettings {
  /**
   * Fetch a preview for each link the first time its card appears, then keep it for good.
   * Off: the plugin never touches the network and cards show the address only.
   */
  fetchPreviews: boolean;
  /** Download the preview image a page advertises (thumbnail). A second request, often to another server (a CDN). */
  loadImages: boolean;
  /** Remove utm_* and similar parameters from the URL before it is fetched. */
  stripTracking: boolean;
  /** Extra query parameters to strip, comma separated. */
  extraTrackingParams: string;
  /** Allow fetching plain http:// pages. Off by default because they travel unencrypted. */
  allowHttp: boolean;
  /** Never fetch these sites, one per line. Cards still show, offline. */
  blockedDomains: string;
  /** If not empty, only these sites are ever fetched, one per line. */
  allowedDomains: string;
  /** Never fetch links that look like tokens, signed links, password resets, unsubscribe links… */
  skipSensitive: boolean;
  showInReadingView: boolean;
  showInLivePreview: boolean;
}

export const DEFAULT_SETTINGS: LinkCardSettings = {
  fetchPreviews: true,
  loadImages: true,
  stripTracking: true,
  extraTrackingParams: "",
  allowHttp: false,
  blockedDomains: "",
  allowedDomains: "",
  skipSensitive: true,
  showInReadingView: true,
  showInLivePreview: true,
};

export function splitList(s: string): string[] {
  return s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
}
