import { LinkCardSettings, splitList } from "./settings";
import { hostMatches, isPrivateHost, looksSensitive, parseUrl, stripTracking } from "./urls";

export type FetchDecision =
  | { allowed: true; fetchUrl: string }
  | { allowed: false; reason: string };

/**
 * The single place that decides whether a URL may leave your computer.
 * Every network request in the plugin goes through this check first.
 */
export function decideFetch(url: string, s: LinkCardSettings): FetchDecision {
  if (!s.fetchPreviews) return { allowed: false, reason: "Previews are turned off" };
  const u = parseUrl(url);
  if (!u) return { allowed: false, reason: "Not a valid URL" };
  if (u.protocol !== "https:" && !(s.allowHttp && u.protocol === "http:")) {
    return { allowed: false, reason: "Only https:// pages are fetched" };
  }
  if (u.username || u.password) return { allowed: false, reason: "URL contains a username or password" };
  if (isPrivateHost(u.hostname)) return { allowed: false, reason: "Local or private network address" };
  if (u.port && u.port !== "443" && u.port !== "80") return { allowed: false, reason: "Non-standard port" };
  if (s.skipSensitive && looksSensitive(u.toString())) return { allowed: false, reason: "Link looks private or one-time (token, reset, unsubscribe…)" };
  if (hostMatches(u.hostname, splitList(s.blockedDomains))) return { allowed: false, reason: "Site is on your blocked list" };
  const allow = splitList(s.allowedDomains);
  if (allow.length && !hostMatches(u.hostname, allow)) return { allowed: false, reason: "Site is not on your allowed list" };

  u.hash = ""; // fragments are never sent anyway; drop them so the cache key is stable
  const fetchUrl = s.stripTracking ? stripTracking(u.toString(), splitList(s.extraTrackingParams)) : u.toString();
  return { allowed: true, fetchUrl };
}

/** Same rules for the preview image, which may live on a different server. */
export function decideImageFetch(imageUrl: string, s: LinkCardSettings): FetchDecision {
  if (!s.loadImages) return { allowed: false, reason: "Images are turned off" };
  // Signed CDN image URLs are common and harmless to load, so the secret-link rule is not applied here.
  return decideFetch(imageUrl, { ...s, allowHttp: false, stripTracking: false, skipSensitive: false });
}
