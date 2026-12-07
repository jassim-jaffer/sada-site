// The reset page's words are proposal 94 §18's, character for character (brief 106 PR A).
//
//   deno test --no-config --allow-read=. tests/reset/reset_words_test.ts
//
// The lines below are copied from 94 §18 ("The reset page"). Two keys are not in §18, and only
// these two: 'retry', a DRAFT line waiting for Jasim's OK on the PR's words sheet (plan 119 §10,
// Senior Dev 7 Dec), and 'switchTo', the language names the site's own pages already use
// (index.html "العربية", ar.html "English").
import { assertEquals } from "./assert.ts";

const S18 = {
  en: {
    titleRecovery: "Choose a new password",
    titleInvite: "Choose your password",
    sub: "For your Sada account.",
    newPassword: "New password",
    hint: "At least 8 characters.",
    again: "Type it again",
    show: "Show password",
    save: "Save new password",
    mismatch: "Those two passwords don't match.",
    expired: "This link has expired or has already been used.",
    expiredHelp: "Reset links work once, and only for a short time. Open the Sada app and ask for a new one.",
    failed: "We couldn't change your password. Ask the app for a new link and try again.",
    changed: "Password changed.",
    doneRecovery: "Open the Sada app and sign in with your new password.",
    doneInvite: "You're all set. Open the Sada app and sign in with this email and your new password.",
  },
  ar: {
    titleRecovery: "اختر كلمة مرور جديدة",
    titleInvite: "اختر كلمة المرور",
    sub: "لحسابك في صدى.",
    newPassword: "كلمة المرور الجديدة",
    hint: "٨ أحرف على الأقل.", // {n} is 8, in Arabic digits on the Arabic side (§10)
    again: "اكتبها مرة أخرى",
    show: "إظهار كلمة المرور",
    save: "حفظ كلمة المرور الجديدة",
    mismatch: "كلمتا المرور غير متطابقتين.",
    expired: "انتهت صلاحية هذا الرابط أو سبق استخدامه.",
    expiredHelp: "يعمل رابط إعادة التعيين مرة واحدة ولوقت قصير. افتح تطبيق صدى واطلب رابطًا جديدًا.",
    failed: "تعذّر تغيير كلمة المرور. اطلب رابطًا جديدًا من التطبيق وحاول مجددًا.",
    changed: "تم تغيير كلمة المرور.",
    doneRecovery: "افتح تطبيق صدى وسجّل الدخول بكلمة المرور الجديدة.",
    doneInvite: "كل شيء جاهز. افتح تطبيق صدى وسجّل الدخول بهذا البريد وكلمة المرور الجديدة.",
  },
};
const NOT_IN_S18 = {
  en: { retry: "We couldn't save your password. Try again.", switchTo: "العربية" },
  ar: { retry: "تعذّر حفظ كلمة المرور. حاول مجددًا.", switchTo: "English" },
};

const ROOT = new URL("../../", import.meta.url);

/** The WORDS object in reset.js, read without running the page. */
async function pageWords(): Promise<Record<string, Record<string, string>>> {
  const js = await Deno.readTextFile(new URL("reset.js", ROOT));
  const start = js.indexOf("var WORDS = {");
  const end = js.indexOf("\n  };\n", start);
  if (start < 0 || end < 0) throw new Error("reset.js: WORDS not found");
  return new Function(`return ${js.slice(start + "var WORDS = ".length, end + 4)}`)();
}

Deno.test("every line on the page is 94 §18's, exactly, plus the two named others", async () => {
  const words = await pageWords();
  for (const lang of ["en", "ar"] as const) {
    assertEquals(words[lang], { ...S18[lang], ...NOT_IN_S18[lang] }, `${lang} words`);
  }
});

Deno.test("straight apostrophes, as §18 writes them; no stray spaces", async () => {
  const words = await pageWords();
  for (const lang of ["en", "ar"]) {
    for (const [k, v] of Object.entries(words[lang])) {
      assertEquals(/[‘’]/.test(v), false, `${lang}.${k} has a curly apostrophe`);
      assertEquals(v, v.trim(), `${lang}.${k} has a leading or trailing space`);
    }
  }
});

Deno.test("the HTML's own text (shown before the script runs) is the same lines, each in its place", async () => {
  const words = await pageWords();
  const html = await Deno.readTextFile(new URL("reset.html", ROOT));
  const body = html.slice(html.indexOf("<body>"), html.indexOf("<footer"));
  // Each element marked data-w="key" holds exactly words.en[key].
  for (const m of body.matchAll(/data-w="(\w+)">([^<]*)</g)) {
    assertEquals(m[2], words.en[m[1]], `data-w="${m[1]}"`);
  }
  assertEquals(/<h1 id="title">([^<]*)</.exec(body)?.[1], words.en.titleRecovery, "the heading");
  assertEquals(/<button type="button" id="lang" lang="ar">([^<]*)</.exec(body)?.[1], words.en.switchTo, "the language switch");
  // Nothing else is written in the page: once those are taken out, no text is left.
  const rest = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/data-w="(\w+)">[^<]*</g, "><")
    .replace(/<h1 id="title">[^<]*</, "<")
    .replace(/<button type="button" id="lang" lang="ar">[^<]*</, "<")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  assertEquals(rest, "", "text in the page that isn't one of the lines");
  // The footer is the site's own, unchanged and in English (as ar.html has it).
  assertEquals(/<footer lang="en" dir="ltr">/.test(html), true, "the footer stays English, left to right");
});
