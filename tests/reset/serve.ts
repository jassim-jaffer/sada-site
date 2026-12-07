// A local stand-in for Cloudflare Pages, for the reset page's tests (brief 106 PR A). Not deployed
// behaviour: Pages publishes this folder as plain files, which is harmless (no secrets in it).
//
//   deno run --allow-net --allow-read tests/reset/serve.ts [--port 8106] [--auth stub|<url>] [--inject-beacon]
//
// * Serves the site's files, with Pages' pretty URLs (/reset → reset.html).
// * Applies _headers exactly as written, for exact paths (all this site's rules are exact).
// * --auth stub: starts a stand-in Supabase Auth on port+1 (stub_auth.ts) and points the page at
//   it; --auth <url>: points it at that Auth (the local Auth rig). Either way the ONE Supabase URL
//   in reset.js and the ONE in _headers' connect-src are swapped, and nothing else; the server
//   refuses to start if either isn't found exactly once. Without --auth nothing is swapped.
// * --inject-beacon: adds Cloudflare's Web Analytics tag to every HTML page, the way the edge does,
//   so the tests can show the content policy refuses it. (The automatic tests point the tag at a
//   local address instead, beaconSrc, so even a failing test can't reach the internet.)
import { startStubAuth } from "./stub_auth.ts";

export const LIVE_AUTH = "https://imbppnlkomsugmmzfynb.supabase.co";
export const BEACON_SRC = "https://static.cloudflareinsights.com/beacon.min.js";
const beaconTag = (src: string) => `<script defer src="${src}" data-cf-beacon='{"token": "b106test"}'></script>`;

const ROOT = new URL("../../", import.meta.url);

export function parseHeaders(text: string): Map<string, [string, string][]> {
  const rules = new Map<string, [string, string][]>();
  let current: [string, string][] | null = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      current = [];
      rules.set(raw.trim(), current);
    } else if (current) {
      const i = raw.indexOf(":");
      current.push([raw.slice(0, i).trim(), raw.slice(i + 1).trim()]);
    }
  }
  return rules;
}

function swapOnce(text: string, from: string, to: string, where: string): string {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`${where}: expected the Supabase URL once, found it ${n} times`);
  return text.replace(from, to);
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  png: "image/png", svg: "image/svg+xml", jpg: "image/jpeg", ico: "image/x-icon",
};

export async function startSite(opts: { port: number; auth?: string; injectBeacon?: boolean; beaconSrc?: string }) {
  let auth = opts.auth;
  let stub: Awaited<ReturnType<typeof startStubAuth>> | null = null;
  if (auth === "stub") {
    stub = await startStubAuth(opts.port + 1);
    auth = stub.url;
  }
  let headersText = await Deno.readTextFile(new URL("_headers", ROOT));
  if (auth) {
    // Every rule that names the Supabase URL names it once; swap each.
    const blocks = headersText.split(LIVE_AUTH).length - 1;
    if (blocks !== 2) throw new Error(`_headers: expected the Supabase URL in 2 rules, found ${blocks}`);
    headersText = headersText.replaceAll(LIVE_AUTH, auth);
  }
  const rules = parseHeaders(headersText);

  const server = Deno.serve({ port: opts.port, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    const url = new URL(req.url);
    let path = decodeURIComponent(url.pathname);
    if (path.includes("..")) return new Response("no", { status: 400 });
    if (path === "/") path = "/index.html";
    let file = path;
    if (!/\.[a-z0-9]+$/i.test(file)) file += ".html";
    let body: Uint8Array<ArrayBuffer>;
    try {
      body = await Deno.readFile(new URL("." + file, ROOT));
    } catch {
      return new Response("not found", { status: 404 });
    }
    const ext = file.split(".").pop()!.toLowerCase();
    const headers = new Headers({ "Content-Type": TYPES[ext] ?? "application/octet-stream" });
    for (const [k, v] of rules.get(path) ?? []) headers.set(k, v);
    if (auth && file === "/reset.js") {
      body = new TextEncoder().encode(swapOnce(new TextDecoder().decode(body), LIVE_AUTH, auth, "reset.js"));
    }
    if (opts.injectBeacon && ext === "html") {
      body = new TextEncoder().encode(new TextDecoder().decode(body).replace("</body>", beaconTag(opts.beaconSrc ?? BEACON_SRC) + "</body>"));
    }
    return new Response(body, { headers });
  });
  return {
    url: `http://127.0.0.1:${opts.port}`,
    authUrl: auth ?? LIVE_AUTH,
    stub,
    async close() {
      await server.shutdown();
      if (stub) await stub.close();
    },
  };
}

if (import.meta.main) {
  const args = Deno.args;
  const val = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const site = await startSite({
    port: Number(val("--port") ?? 8106),
    auth: val("--auth"),
    injectBeacon: args.includes("--inject-beacon"),
  });
  console.log(`site ${site.url} · auth ${site.authUrl}`);
}
