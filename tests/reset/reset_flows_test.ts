// The reset page in a real Chrome (headless, driven over its DevTools protocol), against the local
// stand-in for Cloudflare Pages (serve.ts, which applies _headers) and the stand-in for Supabase
// Auth (stub_auth.ts). Brief 106 PR A, proposal 94 §10.
//
//   deno test --no-config --allow-net=127.0.0.1 --allow-read --allow-write --allow-run --allow-env \
//     tests/reset/reset_flows_test.ts
//
// Chrome is told that every name except 127.0.0.1 doesn't exist, so nothing here can reach the
// internet, even if a check fails. The Cloudflare tag the edge injects is injected here too, at a
// local address, and must be refused by the page's content policy.
//
// What it shows (94 §10):
//   * opening the link (an email scanner, a preview) uses nothing; the link leaves the address bar;
//   * a short or mismatched password sends nothing;
//   * the link is used only on Save, sent to Auth exactly as it came ("pkce_" kept), once;
//   * a save that fails after the link was used keeps the session, and the next press saves;
//   * Auth busy or failing at the link check (429, 503): the try-again line, the link kept and the
//     next press uses it; only Auth refusing the link shows the expired screen (R179-01; the 408
//     rule is checked in reset_headers_test.ts, as Chrome resends a 408 itself);
//   * an invite has its own heading and shows the address when done, as Auth answers it, for both
//     kinds of link; never an address from the URL, and none if Auth's answers carry none (R179-02);
//   * a used link, no link, a link with an error, or a type this page doesn't serve: the expired
//     screen, and nothing sent;
//   * today's links (a session in the address, from Supabase's own sender) save with one call;
//   * Auth unreachable: the try-again line, nothing used, then it saves; a refused session: the
//     ask-for-a-new-link line;
//   * Arabic from the browser's languages, right to left, and the switch;
//   * only the site and Auth are ever asked for anything; Auth sees no Referer and no cookie;
//     nothing is stored (cookies, local or session storage, IndexedDB).
import { startSite } from "./serve.ts";
import { IMPLICIT_SESSION } from "./stub_auth.ts";
import { assertEquals } from "./assert.ts";

const CHROME = Deno.env.get("CHROME") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SITE_PORT = 8126; // the stand-in Auth listens on the next port
const BEACON = "http://127.0.0.1:8129/beacon.min.js"; // nothing listens there

type Msg = { id?: number; method?: string; params?: any; result?: any; error?: { message: string }; sessionId?: string };

class CDP {
  private n = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(m: Msg) => void>();
  constructor(private ws: WebSocket) {
    ws.onmessage = (e) => {
      const m: Msg = JSON.parse(e.data);
      if (m.id !== undefined && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      } else for (const l of this.listeners) l(m);
    };
  }
  static async connect(url: string) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    return new CDP(ws);
  }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const id = ++this.n;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn: (m: Msg) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  close() { this.ws.close(); }
}

async function launchChrome() {
  const dir = await Deno.makeTempDir({ prefix: "b106-chrome-" });
  const child = new Deno.Command(CHROME, {
    args: ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run",
      "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-sync",
      "--disable-component-update", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank"],
    stdout: "null", stderr: "piped",
  }).spawn();
  const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let url = "";
  while (!url) {
    const { value, done } = await reader.read();
    if (done) throw new Error("Chrome stopped before DevTools started:\n" + buf);
    buf += value;
    url = /DevTools listening on (ws:\/\/\S+)/.exec(buf)?.[1] ?? "";
  }
  (async () => { try { while (!(await reader.read()).done) { /* drain */ } } catch { /* closed */ } })();
  return {
    url,
    async close() {
      try { child.kill(); } catch { /* gone */ }
      await child.status;
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    },
  };
}

type Seen = { method: string; path: string; referer: string | null; cookie: boolean; bearer: string | null; body: any };

Deno.test("the reset page, in Chrome", async (t) => {
  const site = await startSite({ port: SITE_PORT, auth: "stub", injectBeacon: true, beaconSrc: BEACON });
  const chrome = await launchChrome();
  const cdp = await CDP.connect(chrome.url);
  const AUTH = site.authUrl;
  const stub = (path: string, body?: unknown) =>
    fetch(AUTH + path, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  const seen = async (): Promise<Seen[]> => (await stub("/__stub/log")).seen;
  const allRequests: { url: string; blocked?: string }[] = [];
  const beaconRefusals: string[] = [];

  // One fresh tab per link, as when a link in an email is opened.
  async function open(url: string, lang = "en-GB") {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const s = (m: string, p: Record<string, unknown> = {}) => cdp.send(m, p, sessionId);
    const byId = new Map<string, { url: string; blocked?: string }>();
    const off = cdp.on((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Network.requestWillBeSent") {
        const r = { url: m.params.request.url as string };
        byId.set(m.params.requestId, r);
        allRequests.push(r);
      } else if (m.method === "Network.loadingFailed") {
        const r = byId.get(m.params.requestId);
        if (r) r.blocked = m.params.blockedReason ?? m.params.errorText;
      } else if (m.method === "Log.entryAdded" || m.method === "Runtime.consoleAPICalled") {
        const text = m.params.entry?.text ?? m.params.args?.map((a: any) => a.value).join(" ") ?? "";
        if (text.includes("Content Security Policy") && text.includes(BEACON)) beaconRefusals.push(text);
      }
    });
    await s("Network.enable");
    await s("Page.enable");
    await s("Runtime.enable");
    await s("Log.enable");
    await s("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (b106 reset test) Chrome", acceptLanguage: lang });
    const loaded = new Promise<void>((resolve) => {
      const stop = cdp.on((m) => { if (m.sessionId === sessionId && m.method === "Page.loadEventFired") { stop(); resolve(); } });
    });
    await s("Page.navigate", { url: site.url + url });
    await loaded;
    const js = async (expression: string) => {
      const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error("page script: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
      return r.result.value;
    };
    const page = {
      js,
      screen: () => js(`['form','invalid','done'].find(id => !document.getElementById(id).classList.contains('hide'))`),
      error: () => js(`document.getElementById('error').classList.contains('hide') ? '' : document.getElementById('error').textContent`),
      async save(pw: string, pw2 = pw) {
        await js(`document.getElementById('pw').value = ${JSON.stringify(pw)}; document.getElementById('pw2').value = ${JSON.stringify(pw2)};
                  document.getElementById('form').requestSubmit();
                  new Promise(r => { const t = setInterval(() => { if (!document.getElementById('submit').disabled) { clearInterval(t); r(true); } }, 20); })`);
        await new Promise((r) => setTimeout(r, 50));
      },
      stored: () => js(`(async () => ({ cookie: document.cookie, local: localStorage.length, session: sessionStorage.length,
                         idb: (await indexedDB.databases()).length }))()`),
      async close() { off(); await cdp.send("Target.closeTarget", { targetId }); },
    };
    return page;
  }
  async function fresh(mode: Record<string, unknown> = {}) {
    await stub("/__stub/reset", {});
    if (Object.keys(mode).length) await stub("/__stub/set", mode);
  }

  try {
    await t.step("opening the link uses nothing, and the link leaves the address bar", async () => {
      await fresh();
      const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery");
      assertEquals(await p.screen(), "form", "screen");
      assertEquals(await p.js("location.href"), site.url + "/reset", "address bar");
      assertEquals(await seen(), [], "requests Auth saw");
      assertEquals(await p.stored(), { cookie: "", local: 0, session: 0, idb: 0 }, "stored");
      await p.close();
    });

    await t.step("a short or mismatched password sends nothing", async () => {
      await fresh();
      const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery");
      await p.save("short");
      assertEquals(await p.error(), "At least 8 characters.", "short");
      await p.save("b106-pass-one", "b106-pass-two");
      assertEquals(await p.error(), "Those two passwords don't match.", "mismatch");
      assertEquals(await seen(), [], "requests Auth saw");
      await p.close();
    });

    await t.step("the link is used only on Save, exactly as it came; a failed save keeps the session; the next press saves", async () => {
      await fresh({ putFail: 1, putStatus: 500 });
      const p = await open("/reset?token_hash=pkce_b106-recovery-pkce&type=recovery");
      await p.save("b106-pass-good");
      assertEquals(await p.error(), "We couldn't save your password. Try again.", "after the failed save");
      await p.save("b106-pass-good");
      assertEquals(await p.screen(), "done", "screen");
      assertEquals(await p.js("document.getElementById('done').innerText.trim()"),
        "Password changed.\n\nOpen the Sada app and sign in with your new password.", "done words");
      const s = await seen();
      assertEquals(s.map((x) => `${x.method} ${x.path}`), ["POST /auth/v1/verify", "PUT /auth/v1/user", "PUT /auth/v1/user"], "calls");
      assertEquals(s[0].body, { type: "recovery", token_hash: "pkce_b106-recovery-pkce" }, "the link, as it came");
      assertEquals(s[1].bearer === s[2].bearer && !!s[1].bearer, true, "the same session, kept");
      assertEquals(s.map((x) => [x.referer, x.cookie]), [[null, false], [null, false], [null, false]], "no Referer, no cookie");
      assertEquals(await p.stored(), { cookie: "", local: 0, session: 0, idb: 0 }, "stored");
      await p.close();
    });

    await t.step("an invite: its own heading, and the address when done", async () => {
      await fresh();
      const p = await open("/reset?token_hash=b106-invite-ok&type=invite");
      assertEquals(await p.js("document.getElementById('title').textContent"), "Choose your password", "heading");
      await p.save("b106-pass-invite");
      assertEquals(await p.screen(), "done", "screen");
      assertEquals(await p.js("[document.getElementById('doneText').textContent, document.getElementById('doneEmail').textContent, document.getElementById('doneChanged').classList.contains('hide')]"),
        ["You're all set. Open the Sada app and sign in with this email and your new password.", "new-creator@example.test", true], "done");
      await p.close();
    });

    await t.step("Auth busy or failing at the link check (429, 503): the try-again line, the link kept; the next press saves", async () => {
      // (408 is shown by reset_headers_test.ts: Chrome resends a 408 itself, so the page never sees one here.)
      for (const status of [429, 503]) {
        await fresh({ verifyFail: 1, verifyStatus: status });
        const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery");
        await p.save("b106-pass-busy");
        assertEquals([status, await p.screen(), await p.error()], [status, "form", "We couldn't save your password. Try again."], "after the first press");
        await p.save("b106-pass-busy");
        assertEquals([status, await p.screen()], [status, "done"], "after the second press");
        const s = await seen();
        assertEquals([status, s.map((x) => `${x.method} ${x.path}`)], [status, ["POST /auth/v1/verify", "POST /auth/v1/verify", "PUT /auth/v1/user"]], "calls");
        // Compared, never printed: the link is not written to the test's output.
        assertEquals([status, s[0].body?.token_hash === s[1].body?.token_hash, typeof s[0].body?.token_hash === "string"], [status, true, true],
          "the same link, sent again as it came");
        assertEquals([status, (await stub("/__stub/log")).saves.length], [status, 1], "one save");
        await p.close();
      }
    });

    await t.step("a link already used: the expired screen", async () => {
      await fresh();
      await stub("/__stub/token", { hash: "b106-used", type: "recovery", email: "listener@example.test", used: true });
      const p = await open("/reset?token_hash=b106-used&type=recovery");
      await p.save("b106-pass-again");
      assertEquals(await p.screen(), "invalid", "screen");
      assertEquals((await seen()).map((x) => `${x.method} ${x.path}`), ["POST /auth/v1/verify"], "calls");
      await p.close();
    });

    await t.step("no link, an error in the link, or a type this page doesn't serve: the expired screen at once, nothing sent", async () => {
      await fresh();
      for (const url of ["/reset", "/reset?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid",
        "/reset#error=access_denied&error_code=otp_expired", "/reset?token_hash=b106-recovery-ok&type=magiclink",
        "/reset?token_hash=b106-recovery-ok&type=signup", "/reset?token_hash=b106-recovery-ok&type=recovery&error=server_error"]) {
        const p = await open(url);
        assertEquals([url, await p.screen(), await p.js("location.href")], [url, "invalid", site.url + "/reset"], "screen and address bar");
        await p.close();
      }
      assertEquals(await seen(), [], "requests Auth saw");
    });

    await t.step("today's invite links (a session in the address): the address as Auth answers the save, never the URL's", async () => {
      await fresh();
      const p = await open(`/reset#access_token=${IMPLICIT_SESSION}&type=invite&expires_in=3600&token_type=bearer&email=b106-from-the-url%40example.test`);
      assertEquals(await p.js("document.getElementById('title').textContent"), "Choose your password", "heading");
      await p.save("b106-pass-invite-today");
      assertEquals(await p.screen(), "done", "screen");
      assertEquals(await p.js("[document.getElementById('doneEmail').textContent, document.getElementById('doneEmail').classList.contains('hide'), document.getElementById('done').innerText.includes('from-the-url')]"),
        ["listener@example.test", false, false], "the address, from Auth's answer");
      await p.close();
    });

    await t.step("an invite whose Auth answers carry no address: none shown, for both kinds of link", async () => {
      for (const url of ["/reset?token_hash=b106-invite-ok&type=invite&email=b106-from-the-url%40example.test",
        `/reset#access_token=${IMPLICIT_SESSION}&type=invite&email=b106-from-the-url%40example.test`]) {
        await fresh({ noEmail: true });
        const p = await open(url);
        await p.save("b106-pass-no-address");
        assertEquals([await p.screen(), await p.js("[document.getElementById('doneEmail').textContent, document.getElementById('doneEmail').classList.contains('hide')]")],
          ["done", ["", true]], url.startsWith("/reset#") ? "today's link" : "the hash link");
        await p.close();
      }
    });

    await t.step("today's links (a session in the address): one save, no link check", async () => {
      await fresh();
      const p = await open(`/reset#access_token=${IMPLICIT_SESSION}&type=recovery&expires_in=3600&token_type=bearer`);
      assertEquals(await p.js("location.href"), site.url + "/reset", "address bar");
      await p.save("b106-pass-implicit");
      assertEquals(await p.screen(), "done", "screen");
      assertEquals((await seen()).map((x) => `${x.method} ${x.path} ${x.bearer}`), [`PUT /auth/v1/user ${IMPLICIT_SESSION}`], "calls");
      await p.close();
    });

    await t.step("Auth unreachable: the try-again line and nothing used; then it saves", async () => {
      await fresh({ noCors: true });
      const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery");
      await p.save("b106-pass-retry");
      assertEquals([await p.screen(), await p.error()], ["form", "We couldn't save your password. Try again."], "after");
      assertEquals(await seen(), [], "requests Auth saw (the browser's own check failed first)");
      await stub("/__stub/set", { noCors: false });
      await p.save("b106-pass-retry");
      assertEquals(await p.screen(), "done", "screen");
      await p.close();
    });

    await t.step("a session Auth no longer accepts: the ask-for-a-new-link line", async () => {
      await fresh({ revoke: true });
      const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery");
      await p.save("b106-pass-revoked");
      assertEquals([await p.screen(), await p.error()],
        ["form", "We couldn't change your password. Ask the app for a new link and try again."], "after");
      await p.close();
    });

    await t.step("Arabic from the browser's languages, right to left; the switch goes back to English", async () => {
      await fresh();
      const p = await open("/reset?token_hash=b106-recovery-ok&type=recovery", "ar-OM,ar;q=0.9,en;q=0.8");
      assertEquals(await p.js("[document.documentElement.lang, document.documentElement.dir, document.title, document.getElementById('title').textContent, document.querySelector('[data-w=hint]').textContent, document.getElementById('lang').textContent]"),
        ["ar", "rtl", "اختر كلمة مرور جديدة — صدى", "اختر كلمة مرور جديدة", "٨ أحرف على الأقل.", "English"], "Arabic");
      await p.js("document.getElementById('lang').click()");
      assertEquals(await p.js("[document.documentElement.lang, document.documentElement.dir, document.getElementById('title').textContent]"),
        ["en", "ltr", "Choose a new password"], "after the switch");
      await p.close();
    });

    await t.step("only the site and Auth were asked for anything; the injected Cloudflare tag was refused", () => {
      const allowed = new Set([new URL(site.url).origin, new URL(AUTH).origin]);
      const elsewhere = allRequests.filter((r) => r.url.startsWith("http") && !allowed.has(new URL(r.url).origin));
      for (const r of elsewhere) assertEquals([r.url, r.blocked], [r.url, "csp"], "a request to another site");
      assertEquals(beaconRefusals.length > 0 || elsewhere.some((r) => r.url === BEACON), true, "the tag was on the page, and refused");
      assertEquals(allRequests.some((r) => r.url.startsWith(site.url + "/reset")), true, "the page was loaded");
    });
  } finally {
    cdp.close();
    await chrome.close();
    await site.close();
  }
});
