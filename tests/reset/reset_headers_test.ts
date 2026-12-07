// The reset page's protections, read from the files themselves (brief 106 PR A, proposal 94 §10
// item 5). reset_flows_test.ts shows the same things happening in Chrome.
//
//   deno test --no-config --allow-read=. --allow-net=127.0.0.1 tests/reset/reset_headers_test.ts
import { LIVE_AUTH, parseHeaders, startSite } from "./serve.ts";
import { assertEquals } from "./assert.ts";

const ROOT = new URL("../../", import.meta.url);
const read = (f: string) => Deno.readTextFile(new URL(f, ROOT));

const CSP = `default-src 'none'; script-src 'self'; style-src 'self'; connect-src ${LIVE_AUTH}; img-src 'self'; ` +
  `base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const PAGE_RULES = [
  ["Content-Security-Policy", CSP],
  ["Referrer-Policy", "no-referrer"],
  ["Cache-Control", "no-store, no-transform"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
];
const FILE_RULES = [["Cache-Control", "no-cache, no-transform"], ["X-Content-Type-Options", "nosniff"]];

Deno.test("_headers: the page (both of its addresses) and its two files, exactly", async () => {
  const rules = parseHeaders(await read("_headers"));
  assertEquals(rules.get("/reset"), PAGE_RULES, "/reset");
  assertEquals(rules.get("/reset.html"), PAGE_RULES, "/reset.html");
  assertEquals(rules.get("/reset.js"), FILE_RULES, "/reset.js");
  assertEquals(rules.get("/reset.css"), FILE_RULES, "/reset.css");
  // Every rule is an exact path (no wildcard here can reach another page).
  assertEquals([...rules.keys()].filter((k) => /[*:]/.test(k)), [], "wildcard rules");
});

Deno.test("reset.html: no inline script or style, nothing from another site, no Referer", async () => {
  const html = await read("reset.html");
  assertEquals([...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1].trim()), ['src="/reset.js" defer'], "scripts");
  assertEquals(/<script[^>]*>[^<]+<\/script>/.test(html), false, "inline script");
  assertEquals(/<style\b|\sstyle=|\son[a-z]+=/i.test(html), false, "inline style or handler");
  assertEquals([...html.matchAll(/<link\b([^>]*)>/g)].map((m) => m[1].trim()), ['rel="stylesheet" href="/reset.css"'], "links");
  assertEquals([...html.matchAll(/(?:src|href)="(https?:)?\/\/[^"]*"/g)].map((m) => m[0]), [], "addresses on other sites");
  assertEquals(html.includes('<meta name="referrer" content="no-referrer">'), true, "referrer meta");
  assertEquals(html.includes('<meta name="robots" content="noindex">'), true, "noindex");
});

Deno.test("reset.js: one Supabase address (the policy's), the publishable key, nothing stored, every call the same way", async () => {
  const js = await read("reset.js");
  assertEquals([...js.matchAll(/https?:\/\/[^'"\s)]+/g)].map((m) => m[0]), [LIVE_AUTH], "addresses in the script");
  assertEquals(/var SUPABASE_KEY = 'sb_publishable_[A-Za-z0-9_-]+';/.test(js), true, "a publishable key, never a secret one");
  assertEquals(/service_role|sb_secret_/.test(js), false, "a secret key");
  assertEquals(/localStorage|sessionStorage|document\.cookie|indexedDB|sendBeacon|new Image|console\./.test(js), false, "storage, beacons or logging");
  assertEquals([...js.matchAll(/\bfetch\(/g)].length, 1, "one fetch, in call()");
  for (const want of ["credentials: 'omit'", "cache: 'no-store'", "referrerPolicy: 'no-referrer'", "mode: 'cors'"]) {
    assertEquals(js.includes(want), true, want);
  }
  assertEquals(/var MIN_LENGTH = 8;/.test(js), true, "the minimum length stays 8");
  assertEquals(js.includes("history.replaceState(null, '', window.location.pathname)"), true, "the link leaves the address bar");
});

Deno.test("reset.js: which of Auth's answers to the link check keep the link (none, 408, 429, 5xx) and which end it (R179-01)", async () => {
  // The rule itself, taken from the page and run here. (Chrome resends a request answered 408 on a
  // reused connection by itself, so the browser test can't show the page a 408; this shows the rule.)
  const js = await read("reset.js");
  const fn = /function tryAgainLater\(status\) \{\n[^}]*\}/.exec(js)?.[0];
  assertEquals(typeof fn, "string", "tryAgainLater found in reset.js");
  const tryAgainLater = new Function(`${fn}; return tryAgainLater;`)() as (s: number) => boolean;
  const keep = [0, 408, 429, 500, 502, 503, 504, 599].filter((s) => tryAgainLater(s));
  const end = [400, 401, 403, 404, 410, 422].filter((s) => !tryAgainLater(s));
  assertEquals([keep, end], [[0, 408, 429, 500, 502, 503, 504, 599], [400, 401, 403, 404, 410, 422]], "kept, ended");
  assertEquals(js.includes("refused: r.status >= 400 && r.status < 500 && !tryAgainLater(r.status)"), true, "the expired screen only for a refusal");
});

Deno.test("the emails' logo: the 4 Oct asset pack's files, byte for byte (plan 119 §2)", async () => {
  // LOGO - full asset pack (4 Oct 2026)/3 web and social/site-header-logo-horizontal@1x.png and @2x.png
  const want: Record<string, string> = {
    "img/email/site-header-logo-horizontal@1x.png": "2b14767242a11e133b6f9f052ddfae4ef5089587bca957d060f61dc28cab3e89",
    "img/email/site-header-logo-horizontal@2x.png": "c18cd23390ce21eaf71641ff536815d9edac660bd6172395e9da5689269775e8",
  };
  const got: Record<string, string> = {};
  for (const f of Object.keys(want)) {
    const bytes = await Deno.readFile(new URL(f, ROOT));
    got[f] = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  assertEquals(got, want, "sha256");
  const files = [...Deno.readDirSync(new URL("img/email/", ROOT))].map((e) => e.name).sort();
  assertEquals(files, ["site-header-logo-horizontal@1x.png", "site-header-logo-horizontal@2x.png"], "img/email holds only these");
});

Deno.test("served as written: the local stand-in for Pages answers with _headers' rules", async () => {
  const site = await startSite({ port: 8136 });
  try {
    for (const path of ["/reset", "/reset.html"]) {
      const r = await fetch(site.url + path);
      await r.body?.cancel();
      assertEquals(PAGE_RULES.map(([k]) => [k, r.headers.get(k)]), PAGE_RULES, path);
    }
    for (const path of ["/reset.js", "/reset.css"]) {
      const r = await fetch(site.url + path);
      await r.body?.cancel();
      assertEquals(FILE_RULES.map(([k]) => [k, r.headers.get(k)]), FILE_RULES, path);
    }
  } finally {
    await site.close();
  }
});
