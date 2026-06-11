import { useState } from 'react';
import type { ResumeData } from '@/utils/types';

interface Props {
  resume: ResumeData;
}

/**
 * Read-only summary of the parsed resume — the "Resume Data" section of the
 * review screen. Contact fields are always shown; the longer lists (experience,
 * education, skills, certifications) are collapsible to keep the popup compact.
 */
export function ResumeSummary({ resume }: Props) {
  const [open, setOpen] = useState(false);
  const fullName = `${resume.firstName} ${resume.lastName}`.trim() || 'Unnamed candidate';

  return (
    <section className="card">
      <header className="card-head">
        <h2>Resume Data</h2>
        <button className="link-btn" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide details' : 'Show details'}
        </button>
      </header>

      <div className="resume-identity">
        <strong>{fullName}</strong>
      </div>

      <ul className="kv">
        <li><span>Email</span>{resume.email || '—'}</li>
        <li><span>Phone</span>{resume.phone || '—'}</li>
        <li><span>Location</span>{resume.location || '—'}</li>
        <li><span>LinkedIn</span>{shorten(resume.linkedin)}</li>
        <li><span>GitHub</span>{shorten(resume.github)}</li>
        <li><span>Skills</span>{resume.skills.length}</li>
      </ul>

      {open && (
        <div className="resume-details">
          <Detail label={`Work experience (${resume.workExperience.length})`}>
            {resume.workExperience.length === 0 ? (
              <p className="muted">None detected.</p>
            ) : (
              <ul className="bullet">
                {resume.workExperience.map((w, i) => (
                  <li key={i}>
                    <strong>{w.title || 'Role'}</strong>
                    {w.company ? ` · ${w.company}` : ''}
                    <span className="muted">
                      {' '}
                      {w.startDate}
                      {(w.startDate || w.endDate) && '–'}
                      {w.current ? 'Present' : w.endDate}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Detail>

          <Detail label={`Education (${resume.education.length})`}>
            {resume.education.length === 0 ? (
              <p className="muted">None detected.</p>
            ) : (
              <ul className="bullet">
                {resume.education.map((e, i) => (
                  <li key={i}>
                    <strong>{e.degree || 'Degree'}</strong>
                    {e.fieldOfStudy ? `, ${e.fieldOfStudy}` : ''}
                    {e.institution ? ` · ${e.institution}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </Detail>

          {resume.skills.length > 0 && (
            <Detail label="Skills">
              <div className="chips">
                {resume.skills.slice(0, 30).map((s, i) => (
                  <span key={i} className="chip">{s}</span>
                ))}
              </div>
            </Detail>
          )}

          {resume.certifications.length > 0 && (
            <Detail label={`Certifications (${resume.certifications.length})`}>
              <ul className="bullet">
                {resume.certifications.map((c, i) => (
                  <li key={i}>
                    {c.name}
                    {c.issuer ? ` — ${c.issuer}` : ''}
                  </li>
                ))}
              </ul>
            </Detail>
          )}
        </div>
      )}
    </section>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="detail">
      <h3>{label}</h3>
      {children}
    </div>
  );
}

function shorten(url: string): string {
  if (!url) return '—';
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}
