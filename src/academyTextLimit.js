/* The one size limit for Academy formatted text (course about, lesson
   description, resource text) — the stored Markdown, formatting included.

   It's counted the way firestore.rules counts it: string size() counts UTF-16
   code units, which is JavaScript's String length (an emoji is 2). Counting the
   same way here means the editor, the save path and the rules always agree.

   Text over the limit is never cut short: the editor shows how far over it is,
   publishing lists it as something to fix, and a save refuses with a clear
   message while the author's text stays in the editor. */
export const TEXT_LIMIT = 20000;
export const TEXT_WARN_AT = 18000;                      // say so before the limit is reached

export const textLength = (v) => String(v ?? "").length;
export const isTextTooLong = (v) => textLength(v) > TEXT_LIMIT;

const n = (x) => x.toLocaleString("en");

/* What the editor shows under a text field. null = nothing to say yet. */
export function textUsage(v) {
  const length = textLength(v);
  if (length > TEXT_LIMIT) return { level: "over", length, message: `${n(length)} / ${n(TEXT_LIMIT)} characters — ${n(length - TEXT_LIMIT)} over the limit. Shorten it so it can be saved and published.` };
  if (length >= TEXT_WARN_AT) return { level: "near", length, message: `${n(length)} / ${n(TEXT_LIMIT)} characters — ${n(TEXT_LIMIT - length)} left.` };
  return null;
}

export const TEXT_TOO_LONG_MESSAGE = `some text is longer than ${n(TEXT_LIMIT)} characters. Shorten it and the draft saves`;

/* For the save path: the text as is, or a refusal — never a shortened copy. */
export function fitText(v) {
  const s = String(v || "");
  if (s.length > TEXT_LIMIT) throw Object.assign(new Error(TEXT_TOO_LONG_MESSAGE), { code: "too-long" });
  return s;
}
