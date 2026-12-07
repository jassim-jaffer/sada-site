// A stand-in for Supabase Auth's two calls the reset page makes (brief 106 PR A), for local tests
// only. It is NOT Auth: it answers the shapes the page reads and records what the page sent, so the
// tests can prove what left the browser. The real Auth rig (supabase/auth at v2.199.0) replaces it
// for the flow tests once Jasim OKs that download.
//
//   POST /auth/v1/verify {type, token_hash}  → a session (with its user), or 403 "otp_expired"
//   PUT  /auth/v1/user   {password} + Bearer → 200 with the user, 401 for an unknown session,
//                                               422 if too short
//
// The test runner (never the page) drives it through /__stub/*: log, reset, set, token.

export type Seen = {
  method: string;
  path: string;
  origin: string | null;
  referer: string | null;
  cookie: boolean;
  apikey: boolean;
  bearer: string | null;
  body: Record<string, unknown> | null; // the password itself is never kept: only its length
};

type Mode = {
  verifyFail: number;  // the next N link checks answer verifyStatus, and leave the link unused
  verifyStatus: number; // what a failing link check answers (503 unless set)
  noEmail: boolean;    // neither answer carries the user's address
  putFail: number;     // the next N password saves answer putStatus
  putStatus: number;   // what a failing save answers (500 unless set)
  revoke: boolean;     // every session is refused (401), as if signed out elsewhere
  noCors: boolean;     // answers carry no CORS header, so the browser can't read them (status 0)
};

const DEFAULT_TOKENS: Record<string, { type: string; email: string }> = {
  "b106-recovery-ok": { type: "recovery", email: "listener@example.test" },
  "pkce_b106-recovery-pkce": { type: "recovery", email: "listener@example.test" },
  "b106-invite-ok": { type: "invite", email: "new-creator@example.test" },
};
export const IMPLICIT_SESSION = "b106-implicit-session";

export async function startStubAuth(port: number) {
  let seen: Seen[] = [];
  let tokens = new Map<string, { type: string; email: string; used: boolean }>();
  let sessions = new Map<string, string>(); // access token → email
  let saves: { email: string; length: number }[] = [];
  const DEFAULT_MODE: Mode = { verifyFail: 0, verifyStatus: 503, noEmail: false, putFail: 0, putStatus: 500, revoke: false, noCors: false };
  let mode: Mode = { ...DEFAULT_MODE };

  function reset() {
    seen = [];
    saves = [];
    tokens = new Map(Object.entries(DEFAULT_TOKENS).map(([k, v]) => [k, { ...v, used: false }]));
    sessions = new Map([[IMPLICIT_SESSION, "listener@example.test"]]);
    mode = { ...DEFAULT_MODE };
  }
  reset();

  const json = (status: number, body: unknown, origin: string | null) => {
    const h = new Headers({ "Content-Type": "application/json" });
    if (origin && !mode.noCors) h.set("Access-Control-Allow-Origin", origin);
    return new Response(JSON.stringify(body), { status, headers: h });
  };

  const server = Deno.serve({ port, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");

    // The runner's own controls.
    if (url.pathname.startsWith("/__stub/")) {
      if (url.pathname === "/__stub/log") return Response.json({ seen, saves, tokens: Object.fromEntries(tokens) });
      if (url.pathname === "/__stub/reset") { reset(); return Response.json({ ok: true }); }
      if (url.pathname === "/__stub/set") { mode = { ...mode, ...(await req.json()) }; return Response.json(mode); }
      if (url.pathname === "/__stub/token") {
        const t = await req.json();
        tokens.set(t.hash, { type: t.type, email: t.email, used: !!t.used });
        return Response.json({ ok: true });
      }
      return new Response("no", { status: 404 });
    }

    if (req.method === "OPTIONS") {
      const h = new Headers();
      if (origin && !mode.noCors) {
        h.set("Access-Control-Allow-Origin", origin);
        h.set("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
        h.set("Access-Control-Allow-Headers", "apikey, authorization, content-type, x-client-info");
      }
      return new Response(null, { status: 204, headers: h });
    }

    let body: Record<string, unknown> | null = null;
    try { body = await req.json(); } catch { body = null; }
    const auth = req.headers.get("authorization");
    const bearer = auth && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const record: Seen = {
      method: req.method,
      path: url.pathname + url.search,
      origin,
      referer: req.headers.get("referer"),
      cookie: req.headers.has("cookie"),
      apikey: req.headers.has("apikey"),
      bearer,
      body: body && "password" in body ? { password_length: String(body.password ?? "").length } : body,
    };
    seen.push(record);

    if (req.method === "POST" && url.pathname === "/auth/v1/verify") {
      if (mode.verifyFail > 0) {
        mode.verifyFail--;
        return json(mode.verifyStatus, { code: mode.verifyStatus, msg: "stand-in failure" }, origin);
      }
      const hash = String(body?.token_hash ?? "");
      const t = tokens.get(hash);
      if (!t || t.used || t.type !== body?.type) {
        return json(403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" }, origin);
      }
      t.used = true;
      const access = "sess-" + crypto.randomUUID();
      sessions.set(access, t.email);
      return json(200, {
        access_token: access, token_type: "bearer", expires_in: 3600, refresh_token: "r-" + crypto.randomUUID(),
        user: mode.noEmail ? { id: crypto.randomUUID() } : { id: crypto.randomUUID(), email: t.email },
      }, origin);
    }

    if (req.method === "PUT" && url.pathname === "/auth/v1/user") {
      const email = bearer ? sessions.get(bearer) : undefined;
      if (!email || mode.revoke) return json(401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" }, origin);
      if (mode.putFail > 0) {
        mode.putFail--;
        return json(mode.putStatus, { code: mode.putStatus, msg: "stand-in failure" }, origin);
      }
      const pw = String(body?.password ?? "");
      if (pw.length < 8) return json(422, { code: 422, error_code: "weak_password", msg: "too short" }, origin);
      saves.push({ email, length: pw.length });
      return json(200, mode.noEmail ? { id: crypto.randomUUID() } : { id: crypto.randomUUID(), email }, origin);
    }

    return json(404, { msg: "not here" }, origin);
  });

  return {
    url: `http://127.0.0.1:${port}`,
    async close() { await server.shutdown(); },
  };
}
