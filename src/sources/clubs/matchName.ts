// Is this roster card this player? (2026-12-22) Club pages use the name on the shirt, the provider the one in the
// passport: "Rose Lavelle" / Rosemary Lavelle, "Alonso Martínez" / Adrián Alonso Martínez Batista, "Narumi" / Narumi
// Miura, "Mateja Djordjević" / Mateja Đorđević. A wrong face is worse than a missing one, so a surname on its own
// never matches a card that also gives a first name: both must agree. Pure: tests/photos/matchName.test.ts.

export interface PersonName { display_name: string; first_name?: string | null; last_name?: string | null }

const LETTERS: Record<string, string> = { đ: 'd', ø: 'o', ł: 'l', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe' };
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

/** Lower-case words without accents, suffixes or page furniture ("| Oihane", "Bruninha null", "Rebeca (ON LOAN)"). */
export function nameWords(s: string): string[] {
  return s.replace(/\([^)]*\)/g, ' ').replace(/\u00ad/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[đøłıßæœ]/g, (c) => LETTERS[c]!).replace(/dj/g, 'd').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ')
    .trim().split(' ').filter((w) => w && w !== 'null' && !SUFFIX.has(w));
}

/** Short forms that are not simply the start of the long name. */
const NICKNAMES: Record<string, string[]> = {
  abiola: ['tola'], abrahim: ['brem'], amanda: ['mandy'], andrew: ['drew'], anthony: ['tony'], charles: ['chuck'], edward: ['ted'], elizabeth: ['liz', 'betsy', 'beth'],
  itumeleng: ['tumi'], john: ['jack'], kalyssa: ['kiki'], lionel: ['leo'], lizbeth: ['jacquie'], margaret: ['midge', 'peggy'], maurice: ['mo'], miranda: ['mandy'],
  reginald: ['reggie'], richard: ['dick'], robert: ['bob', 'bobby'], theodore: ['ted'], theresa: ['tess'], william: ['bill', 'billy'],
};

/** Every letter of the short name in order inside the long one: Manny / Emanuel (one n), Beto / Roberto, Zeke / Ezekiel. */
function inside(short: string, long: string): boolean {
  let i = 0;
  const s = short.replace(/(.)\1/g, '$1').replace(/(?:ie|y|i)$/, '');
  for (const ch of long) if (ch === s[i]) i++;
  return s.length >= 3 && i === s.length;
}

/** Two first names for one person: the same, an initial, the same opening, or a nickname. */
function sameFirst(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (l.startsWith(s) && (s.length >= 3 || s.length === 1)) return true;
  // "E. Beardsley" / Liz: the initial of the long name.
  if (s.length === 1) return Object.entries(NICKNAMES).some(([long, short]) => long[0] === s && short.includes(l));
  // Nick / Nicholas, Maddie / Madison, Aleksey / Alexey: the same opening is enough beside a matching surname.
  if (s.length >= 2 && s.slice(0, 2) === l.slice(0, 2)) return true;
  return inside(s, l) || !!NICKNAMES[l]?.includes(s) || !!NICKNAMES[s]?.includes(l);
}

/** At most one letter added, dropped, changed or swapped with its neighbour. */
function oneSlip(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

export function sameName(card: string, p: PersonName): boolean {
  const c = nameWords(card), shown = nameWords(p.display_name);
  if (!c.length || !shown.length) return false;
  const first = nameWords(p.first_name ?? ''), last = nameWords(p.last_name ?? '');
  const given = new Set([...first, ...(shown.length > 1 ? shown.slice(0, 1) : [])]);
  const family = new Set([...last, ...(shown.length > 1 ? shown.slice(1) : [])]);
  // One word ("Narumi", or CF Montréal's surname files): what the player is called, their first name or first surname.
  if (c.length === 1) return c[0]!.length >= 3 && (c[0] === shown.join('') || c[0] === first[0] || c[0] === (last[0] ?? shown.at(-1)));
  // The provider knows one word ("Price"): the card's surname.
  if (shown.length === 1 && !first.length && !last.length) return c.at(-1) === shown[0];
  // "Jeong Sangbin" / Sang-Bin Jeong.
  const joined = c.join('');
  if (joined === shown.join('') || (first.length && last.length && (joined === [...first, ...last].join('') || joined === [...last, ...first].join('')))) return true;
  // Every word of the card is one of the player's, a surname among them.
  if (c.every((w) => given.has(w) || family.has(w)) && c.some((w) => family.has(w)) && new Set(c).size > 1) return true;
  const surname = c.slice(1).filter((w) => w.length >= 3);
  const firstOk = [...given].some((g) => sameFirst(c[0]!, g))
    // "A.J. Marcucci" / Anthony Joseph: the initials in order.
    || (first.length > 1 && (c[0] === first.map((w) => w[0]).join('') || (c[0]!.length === 1 && c[0] === first[0]![0])));
  if (firstOk && surname.some((w) => family.has(w))) return true;
  // A slip in a long surname, only with the very same first name.
  return given.has(c[0]!) && surname.some((w) => w.length >= 6 && [...family].some((f) => f.length >= 6 && oneSlip(w, f)));
}
