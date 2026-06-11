/**
 * Core domain types shared across background, content, popup and AI layers.
 *
 * Keeping a single source of truth for the resume schema and field models
 * means the AI prompts, the mapping engine and the React UI all agree on
 * shape — there is no place where a field name can silently drift.
 */

/* -------------------------------------------------------------------------- */
/*  Resume data model                                                          */
/* -------------------------------------------------------------------------- */

export interface EducationEntry {
  institution: string;
  degree: string;
  fieldOfStudy: string;
  startDate: string; // ISO-ish string, e.g. "2016-09" — left fuzzy on purpose
  endDate: string; // "" or "Present" allowed
  gpa?: string;
  location?: string;
}

export interface WorkExperienceEntry {
  company: string;
  title: string;
  location?: string;
  startDate: string;
  endDate: string; // "" or "Present" allowed
  current: boolean;
  summary: string; // 1-3 sentence role summary
  highlights: string[]; // bullet achievements
}

export interface CertificationEntry {
  name: string;
  issuer: string;
  issueDate?: string;
  expirationDate?: string;
  credentialId?: string;
}

/**
 * The canonical structured resume. Every key here is a target the semantic
 * mapper can map a Workday field onto. The shape is deliberately flat at the
 * top level so dotted paths ("workExperience.0.company") stay readable.
 */
export interface ResumeData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  github: string;
  education: EducationEntry[];
  workExperience: WorkExperienceEntry[];
  skills: string[];
  certifications: CertificationEntry[];
  /** Free-form extras the model extracted but that don't fit the schema. */
  additional?: Record<string, string>;
}

export const EMPTY_RESUME: ResumeData = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  location: '',
  linkedin: '',
  github: '',
  education: [],
  workExperience: [],
  skills: [],
  certifications: [],
};

/* -------------------------------------------------------------------------- */
/*  Form field model (the result of scanning a Workday page)                   */
/* -------------------------------------------------------------------------- */

export type FieldKind =
  | 'text'
  | 'email'
  | 'tel'
  | 'url'
  | 'number'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'date'
  | 'file'
  | 'unknown';

export interface FieldOption {
  /** The machine value submitted (option value, radio value, etc.). */
  value: string;
  /** The human-visible label. */
  label: string;
}

/**
 * A descriptor for a single scanned form control. This is a *serializable*
 * snapshot — it carries no live DOM reference so it can cross the
 * content→background message boundary. The content script keeps a parallel
 * `Map<fieldId, Element>` to re-resolve the element when filling.
 */
export interface ScannedField {
  /** Stable id assigned by the scanner (data-waf-id). */
  id: string;
  kind: FieldKind;
  /** Best-effort human label derived from <label>, aria-*, placeholder, etc. */
  label: string;
  /** Raw attributes that help the AI disambiguate, never used as hard rules. */
  name?: string;
  placeholder?: string;
  ariaLabel?: string;
  autocomplete?: string;
  /** Nearby visible text (legend, heading, helper text) for extra context. */
  context?: string;
  /** Whether the field is marked required in the DOM. */
  required: boolean;
  /** Options for select / radio / checkbox groups. */
  options?: FieldOption[];
  /** Current value if already populated. */
  currentValue?: string;
  /** Which Workday step this field was found on. */
  step?: WorkdayStep;
}

/* -------------------------------------------------------------------------- */
/*  Semantic mapping (AI output)                                               */
/* -------------------------------------------------------------------------- */

export interface FieldMapping {
  fieldId: string;
  /** Dotted path into ResumeData, e.g. "firstName" or "workExperience.0.company". */
  resumePath: string | null;
  /** The value we intend to type / select. For options this is the option value. */
  suggestedValue: string;
  /** For select/radio: the option label we intend to choose (for display). */
  suggestedLabel?: string;
  /** 0..1 model confidence that this mapping is correct. */
  confidence: number;
  /** Short human-readable justification, surfaced in the review UI. */
  reason: string;
  /** Set true by the user in the review screen; only true fields get filled. */
  approved: boolean;
}

export type MappingStatus = 'idle' | 'scanning' | 'mapping' | 'ready' | 'error';

/* -------------------------------------------------------------------------- */
/*  Workday workflow steps                                                     */
/* -------------------------------------------------------------------------- */

export type WorkdayStep =
  | 'sign-in'
  | 'profile'
  | 'my-information'
  | 'experience'
  | 'education'
  | 'application-questions'
  | 'voluntary-disclosures'
  | 'self-identify'
  | 'review'
  | 'unknown';

/* -------------------------------------------------------------------------- */
/*  Settings                                                                    */
/* -------------------------------------------------------------------------- */

/** Which LLM backend to use. Groq is free and OpenAI-compatible. */
export type AiProvider = 'openai' | 'groq';

export interface ExtensionSettings {
  /** Selected LLM provider. */
  provider: AiProvider;
  /** API key for the selected provider (OpenAI sk-… or Groq gsk_…). */
  openAiApiKey: string;
  model: string;
  /** Fields at or above this confidence are pre-approved in the review UI. */
  autoApproveThreshold: number;
  /** When false, the in-page review overlay is suppressed (popup-only flow). */
  showOverlay: boolean;
}

/** Sensible default model per provider. */
export const DEFAULT_MODEL: Record<AiProvider, string> = {
  openai: 'gpt-4o-mini',
  groq: 'llama-3.3-70b-versatile',
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  provider: 'openai',
  openAiApiKey: '',
  model: 'gpt-4o-mini',
  autoApproveThreshold: 0.85,
  showOverlay: true,
};

/* -------------------------------------------------------------------------- */
/*  Result helper                                                              */
/* -------------------------------------------------------------------------- */

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const err = <T = never>(error: string): Result<T> => ({
  ok: false,
  error,
});
