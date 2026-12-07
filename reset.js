// The reset page (sada.com.om/reset): brief 106 PR A, proposal 94 §10.
//
// What it promises:
//   * The link is used only when Save is pressed and both boxes pass (§10 items 1–2), so an email
//     scanner that opens the page can't use it up.
//   * The link's hash is sent to Supabase Auth exactly as it came, "pkce_" included (item 4).
//   * The link is read once, then wiped from the address bar and history; it is kept only in this
//     script's memory, never stored, and never sent anywhere but Auth (item 5). The page sends no
//     Referer, loads nothing from any other site, and its _headers content policy refuses anything
//     injected.
//   * If saving fails after the link was used, the verified session stays in memory and Save tries
//     again with it (item 3).
//   * If Auth can't answer the link check (unreachable, 408, 429 or a 5xx), the link stays in memory
//     and Save tries it again; only Auth refusing the link itself shows the expired screen (R179-01).
//   * After an invite the done screen shows the account's address only as Auth's own answer gives it,
//     never from the address bar; with no address in Auth's answers it shows none (R179-02).
//   * English or Arabic, from the browser's languages, with a switch (item 6). The words are 94 §18's,
//     exactly; reset_words_test.ts checks them character for character.
//
// Every request goes to SUPABASE_URL only. The key below is the project's PUBLISHABLE key (it is
// meant to be in web pages; it grants nothing a visitor doesn't already have).
(function () {
  'use strict';

  var SUPABASE_URL = 'https://imbppnlkomsugmmzfynb.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_ZnV2CrnmwppnVmOGzkql4w__BJrqnI4';
  var MIN_LENGTH = 8;   // the one minimum everywhere (94 §10 item 9); the hint below is fixed to it

  // 94 §18, exactly, plus 'retry' (plan 119 §10): Jasim OK'd its English on 7 Dec (OK sheet 129);
  // its Arabic is settled.
  var WORDS = {
    en: {
      titleRecovery: 'Choose a new password',
      titleInvite: 'Choose your password',
      sub: 'For your Sada account.',
      newPassword: 'New password',
      hint: 'At least 8 characters.',
      again: 'Type it again',
      show: 'Show password',
      save: 'Save new password',
      mismatch: 'Those two passwords don\'t match.',
      expired: 'This link has expired or has already been used.',
      expiredHelp: 'Reset links work once, and only for a short time. Open the Sada app and ask for a new one.',
      failed: 'We couldn\'t change your password. Ask the app for a new link and try again.',
      retry: 'We couldn\'t save your password. Try again.',
      changed: 'Password changed.',
      doneRecovery: 'Open the Sada app and sign in with your new password.',
      doneInvite: 'You\'re all set. Open the Sada app and sign in with this email and your new password.',
      switchTo: 'العربية'
    },
    ar: {
      titleRecovery: 'اختر كلمة مرور جديدة',
      titleInvite: 'اختر كلمة المرور',
      sub: 'لحسابك في صدى.',
      newPassword: 'كلمة المرور الجديدة',
      hint: '٨ أحرف على الأقل.',
      again: 'اكتبها مرة أخرى',
      show: 'إظهار كلمة المرور',
      save: 'حفظ كلمة المرور الجديدة',
      mismatch: 'كلمتا المرور غير متطابقتين.',
      expired: 'انتهت صلاحية هذا الرابط أو سبق استخدامه.',
      expiredHelp: 'يعمل رابط إعادة التعيين مرة واحدة ولوقت قصير. افتح تطبيق صدى واطلب رابطًا جديدًا.',
      failed: 'تعذّر تغيير كلمة المرور. اطلب رابطًا جديدًا من التطبيق وحاول مجددًا.',
      retry: 'تعذّر حفظ كلمة المرور. حاول مجددًا.',
      changed: 'تم تغيير كلمة المرور.',
      doneRecovery: 'افتح تطبيق صدى وسجّل الدخول بكلمة المرور الجديدة.',
      doneInvite: 'كل شيء جاهز. افتح تطبيق صدى وسجّل الدخول بهذا البريد وكلمة المرور الجديدة.',
      switchTo: 'English'
    }
  };

  // Everything the page knows, in memory only.
  var state = {
    lang: 'en',
    type: 'recovery',     // 'recovery' or 'invite'
    tokenHash: null,      // the link, exactly as it came; cleared once the password is saved
    session: null,        // the verified session's access token; kept if a save fails
    email: null,          // the account's address, only from Auth's answers (shown after an invite)
    screen: 'form',       // 'form' | 'invalid' | 'done'
    error: null,          // the key of the line in the error box, or null
    busy: false
  };

  var el = function (id) { return document.getElementById(id); };

  function pickLanguage() {
    var list = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    for (var i = 0; i < list.length; i++) {
      var l = String(list[i]).toLowerCase();
      if (l.indexOf('ar') === 0) return 'ar';
      if (l.indexOf('en') === 0) return 'en';
    }
    return 'en';
  }

  function render() {
    var w = WORDS[state.lang];
    document.documentElement.lang = state.lang;
    document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
    var title = state.type === 'invite' ? w.titleInvite : w.titleRecovery;
    el('title').textContent = title;
    document.title = title + ' — ' + (state.lang === 'ar' ? 'صدى' : 'Sada');
    var marked = document.querySelectorAll('[data-w]');
    for (var i = 0; i < marked.length; i++) marked[i].textContent = w[marked[i].getAttribute('data-w')];
    var sw = el('lang');
    sw.textContent = w.switchTo;
    sw.lang = state.lang === 'ar' ? 'en' : 'ar';
    el('submit').disabled = state.busy;

    el('form').classList.toggle('hide', state.screen !== 'form');
    el('invalid').classList.toggle('hide', state.screen !== 'invalid');
    el('done').classList.toggle('hide', state.screen !== 'done');
    el('error').classList.toggle('hide', !state.error);
    el('error').textContent = state.error ? w[state.error] : '';

    var invite = state.type === 'invite';
    el('doneChanged').classList.toggle('hide', invite);
    el('doneText').textContent = invite ? w.doneInvite : w.doneRecovery;
    el('doneEmail').textContent = invite && state.email ? state.email : '';
    el('doneEmail').classList.toggle('hide', !(invite && state.email));
  }

  // Read the link once, keep it in memory, and wipe it from the address bar and history.
  function readLink() {
    var query = new URLSearchParams(window.location.search);
    var hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (window.location.search || window.location.hash) {
      history.replaceState(null, '', window.location.pathname);
    }
    var type = query.get('type') || hash.get('type') || 'recovery';
    if (type !== 'recovery' && type !== 'invite') return false;
    state.type = type;
    if (query.get('error') || query.get('error_description') || hash.get('error') || hash.get('error_description')) return false;
    // A session in the fragment: links from Supabase's own (team-only) sender, until switch-on.
    var accessToken = hash.get('access_token');
    if (accessToken) { state.session = accessToken; return true; }
    var tokenHash = query.get('token_hash');
    if (tokenHash) { state.tokenHash = tokenHash; return true; }
    return false;
  }

  // An address from one of Auth's answers, or null. Never from the URL.
  function addressIn(user) {
    return user && typeof user.email === 'string' && user.email ? user.email : null;
  }

  // Auth couldn't answer (no answer, a timeout, too many requests, a server fault): nothing about the
  // link was decided, so it is kept and Save tries it again.
  function tryAgainLater(status) {
    return status === 0 || status === 408 || status === 429 || status >= 500;
  }

  function call(method, path, body, bearer) {
    var headers = { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' };
    if (bearer) headers['Authorization'] = 'Bearer ' + bearer;
    return fetch(SUPABASE_URL + path, {
      method: method, headers: headers, body: JSON.stringify(body),
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', mode: 'cors'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, ok: r.ok, body: b || {} }; });
    }, function () {
      return { status: 0, ok: false, body: {} };   // the server couldn't be reached
    });
  }

  // The password is saved. Everything about the link is dropped from memory here.
  function saved() {
    // ── Wallet A3 (addendum 115b) adds its one call HERE, before the clearing below: it posts
    //    state.tokenHash (the hash this page just used) in a request BODY to Sada's own endpoint.
    //    Nothing else is added to this page.
    state.tokenHash = null;
    state.session = null;
    state.screen = 'done';
  }

  function onSave(e) {
    e.preventDefault();
    if (state.busy || state.screen !== 'form') return;
    var pw = el('pw').value, pw2 = el('pw2').value;
    state.error = null;
    if (pw.length < MIN_LENGTH) { state.error = 'hint'; render(); return; }
    if (pw !== pw2) { state.error = 'mismatch'; render(); return; }
    state.busy = true;
    render();

    var verified = state.session
      ? Promise.resolve({ ok: true })
      : call('POST', '/auth/v1/verify', { type: state.type, token_hash: state.tokenHash }).then(function (r) {
          if (r.ok && r.body.access_token) {
            state.session = r.body.access_token;
            state.email = addressIn(r.body.user);
            return { ok: true };
          }
          // Only Auth refusing the link (a 4xx other than 408 and 429) ends it.
          return { ok: false, refused: r.status >= 400 && r.status < 500 && !tryAgainLater(r.status) };
        });

    verified.then(function (v) {
      if (!v.ok) {
        if (v.refused) { state.screen = 'invalid'; state.tokenHash = null; }
        else state.error = 'retry';   // the link is kept; Save tries it again
        return null;
      }
      return call('PUT', '/auth/v1/user', { password: pw }, state.session).then(function (r) {
        if (r.ok) {
          // The saved account's own address, as Auth answers it (today's links carry none before this).
          state.email = addressIn(r.body) || state.email;
          saved();
          return;
        }
        if (r.status === 401 || r.status === 403) {
          // The verified session is no longer accepted: only a new link helps.
          state.session = null;
          state.error = 'failed';
          return;
        }
        state.error = 'retry';   // the session is kept; Save tries again with it
      });
    }).then(function () {
      state.busy = false;
      render();
    });
  }

  function start() {
    state.lang = pickLanguage();
    state.screen = readLink() ? 'form' : 'invalid';
    el('lang').addEventListener('click', function () {
      state.lang = state.lang === 'ar' ? 'en' : 'ar';
      render();
    });
    el('reveal').addEventListener('change', function (e) {
      var t = e.target.checked ? 'text' : 'password';
      el('pw').type = t; el('pw2').type = t;
    });
    el('form').addEventListener('submit', onSave);
    render();
    if (state.screen === 'form') el('pw').focus();
  }

  start();
})();
