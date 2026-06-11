/**
 * heuristicResumeParser.ts
 * ---------------------------------------------------------------------------
 * A no-AI, regex-based resume parser used as a FALLBACK when OpenAI is
 * unavailable (no API key, 401, network error, quota exhausted).
 *
 * It will never be as good as the LLM parser — it focuses on the high-value,
 * reliably-extractable fields (name, email, phone, location, LinkedIn, GitHub,
 * and a best-effort skills list) so the extension is usable end-to-end without
 * a key. Work experience / education are left to the AI parser, since reliably
 * structuring them from free text without an LLM is error-prone.
 */

import { normalizeResume } from './openaiResumeParser';
import type { ResumeData } from '@/utils/types';

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const PHONE_RE = /(\+?\d[\d\s().-]{7,}\d)/;
const LINKEDIN_RE = /(https?:\/\/)?(www\.)?linkedin\.com\/[^\s)|,]+/i;
const GITHUB_RE = /(https?:\/\/)?(www\.)?github\.com\/[^\s)|,]+/i;
// "City, ST" / "City, Country" — first token has NO dots (so "Node.js" can't match).
const LOCATION_RE = /\b([A-Z][a-zA-Z'\-]+(?:\s[A-Z][a-zA-Z'\-]+){0,2}),\s*([A-Z]{2}|[A-Z][a-zA-Z]+)\b/;

export function heuristicParseResume(text: string): ResumeData {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const email = first(text.match(EMAIL_RE));
  const linkedin = normalizeUrl(first(text.match(LINKEDIN_RE)));
  const github = normalizeUrl(first(text.match(GITHUB_RE)));
  const phone = pickPhone(text);
  const location = extractLocation(lines);
  const { firstName, lastName } = guessName(lines, email);
  const skills = extractSkills(lines);

  return normalizeResume({
    firstName,
    lastName,
    email,
    phone,
    location,
    linkedin,
    github,
    skills,
    // Experience/education intentionally left empty for the heuristic path.
    education: [],
    workExperience: [],
    certifications: [],
  });
}

/* -------------------------------------------------------------------------- */
/*  Field extractors                                                           */
/* -------------------------------------------------------------------------- */

function guessName(lines: string[], email: string): { firstName: string; lastName: string } {
  // 1) Prefer the first short, alphabetic line near the top (typical header).
  for (const line of lines.slice(0, 6)) {
    if (looksLikeName(line)) {
      const parts = line.split(/\s+/);
      return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
    }
  }
  // 2) Fall back to deriving from the email local-part (e.g. john.doe@…).
  if (email) {
    const local = email.split('@')[0].replace(/\d+/g, '');
    const parts = local.split(/[._-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return { firstName: cap(parts[0]), lastName: cap(parts[1]) };
    }
    if (parts.length === 1) return { firstName: cap(parts[0]), lastName: '' };
  }
  return { firstName: '', lastName: '' };
}

function looksLikeName(line: string): boolean {
  if (line.length > 40) return false;
  if (/[@\d:/]/.test(line)) return false; // emails, dates, urls, times
  const words = line.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  // Each word starts with a capital letter.
  return words.every((w) => /^[A-Z][a-zA-Z.\-']*$/.test(w));
}

// US state codes + common countries + Indian states/UTs. A location candidate
// is only accepted if its second part is in this set — this is what keeps
// "Algorithms, OOP" or "Node.js, Express" from being mistaken for a location.
const US_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(
    ' ',
  ),
);
const REGIONS = new Set(
  [
    // countries
    'india', 'united states', 'usa', 'us', 'uk', 'united kingdom', 'canada',
    'australia', 'germany', 'france', 'singapore', 'uae', 'netherlands',
    'ireland', 'spain', 'italy', 'japan', 'china', 'remote',
    // Indian states / UTs (common)
    'maharashtra', 'karnataka', 'delhi', 'new delhi', 'tamil nadu', 'telangana',
    'uttar pradesh', 'gujarat', 'west bengal', 'rajasthan', 'kerala', 'punjab',
    'haryana', 'madhya pradesh', 'bihar', 'andhra pradesh', 'odisha',
    'chhattisgarh', 'jharkhand', 'assam', 'goa', 'uttarakhand', 'chandigarh',
  ].map((s) => s.toLowerCase()),
);

/**
 * Find a location conservatively. We only look in the header region, skip
 * skills/coursework lines, and ONLY accept a "City, Region" match where Region
 * is a real US state code or a known country/Indian state. A wrong location is
 * worse than a blank one, so anything uncertain returns "".
 */
function extractLocation(lines: string[]): string {
  const head = lines.slice(0, 14);
  const re = new RegExp(LOCATION_RE, 'g');
  for (const line of head) {
    if (isNonLocationLine(line)) continue;
    for (const m of line.matchAll(re)) {
      const city = m[1].trim();
      const region = m[2].trim();
      if (isRealRegion(region)) return `${city}, ${region}`;
    }
  }
  return '';
}

function isRealRegion(region: string): boolean {
  if (/^[A-Z]{2}$/.test(region)) return US_STATES.has(region.toUpperCase());
  return REGIONS.has(region.toLowerCase());
}

/** Lines that commonly produce false-positive "X, Y" matches. */
function isNonLocationLine(line: string): boolean {
  return /\b(skills?|tech(nolog)?|stack|framework|language|tools?|librar(y|ies)|frontend|backend|database|coursework|relevant|projects?|objective|summary|certification|achievement|concepts?|topics?)\b/i.test(
    line,
  );
}

function pickPhone(text: string): string {
  const match = text.match(PHONE_RE);
  if (!match) return '';
  const raw = match[0].trim();
  // Require at least 7 digits to avoid catching years / IDs.
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? raw : '';
}

function extractSkills(lines: string[]): string[] {
  const idx = lines.findIndex((l) => /^skills?\b|^technical skills\b|^core competencies\b/i.test(l));
  if (idx === -1) return [];

  // Same line after a colon, or the following 1-3 lines.
  const collected: string[] = [];
  const sameLine = lines[idx].split(/:/).slice(1).join(':');
  if (sameLine) collected.push(sameLine);
  for (let i = idx + 1; i < Math.min(idx + 4, lines.length); i++) {
    const l = lines[i];
    if (/^(experience|education|projects|work|employment)\b/i.test(l)) break;
    collected.push(l);
  }

  return collected
    // Drop "Backend:" / "Languages:" style category prefixes on each segment.
    .map((seg) => seg.replace(/^[A-Za-z /&]{2,20}:\s*/, ''))
    .join(',')
    .split(/[,;•|·]/)
    .map((s) => s.replace(/^[-–\s]+/, '').trim())
    // Strip any remaining leading "Category:" on individual skills.
    .map((s) => (/:/.test(s) ? s.split(':').pop()!.trim() : s))
    .filter((s) => s.length > 1 && s.length < 40)
    .slice(0, 40);
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function first(match: RegExpMatchArray | null): string {
  return match ? match[0].trim() : '';
}

function normalizeUrl(url: string): string {
  if (!url) return '';
  return url.startsWith('http') ? url : `https://${url}`;
}

function cap(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : '';
}
