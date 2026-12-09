// A worker's importScripts of a Scramjet file bypasses the page's service worker
// and reaches the server as /proxy/~/sj/<a>/<b>/<target>. Only the site's own
// /proxy/ files are served; the target's origin and path are checked here.
export function proxyAssetPath(pathname: string, origin: string): string | null {
  const marker = "/proxy/~/sj/";
  if (!pathname.startsWith(marker)) return null;
  const parts = pathname.slice(marker.length).split("/");
  if (parts.length < 3) return null;
  let target: URL;
  try {
    target = new URL(decodeURIComponent(parts.slice(2).join("/")));
  } catch {
    return null;
  }
  if (target.origin !== origin || !target.pathname.startsWith("/proxy/")) return null;
  return target.pathname.slice("/proxy".length);
}
