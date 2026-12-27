// The apps send Accept-Language: en, hi or gu. Server-written text (error messages, later
// notifications) follows it; anything else falls back to English.
export const languages = ['en', 'hi', 'gu'] as const;
export type Language = (typeof languages)[number];

export function pickLanguage(header: string | undefined): Language {
  if (!header) {
    return 'en';
  }
  // "hi-IN,hi;q=0.9,en;q=0.8": take the tags in order, ignoring weights (the apps send one).
  for (const part of header.split(',')) {
    const tag = part.split(';')[0]?.trim().toLowerCase().slice(0, 2);
    const match = languages.find(language => language === tag);
    if (match) {
      return match;
    }
  }
  return 'en';
}
