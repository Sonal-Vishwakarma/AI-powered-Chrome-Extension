import { useRef, useState } from 'react';
import { extractResumeText, detectFileKind } from '@/parser/resumeParser';
import { sendToBackground } from '@/utils/messaging';
import type { ResumeData } from '@/utils/types';

interface Props {
  resume: ResumeData | null;
  hasApiKey: boolean;
  onParsed: (resume: ResumeData) => void;
  onCleared: () => void;
  onNeedKey: () => void;
}

type Phase = 'idle' | 'extracting' | 'structuring' | 'error';

export function ResumeUpload({ resume, hasApiKey, onParsed, onCleared, onNeedKey }: Props) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setError('');
    if (!hasApiKey) {
      setError('Add your OpenAI API key in Settings before parsing.');
      onNeedKey();
      return;
    }
    if (!detectFileKind(file)) {
      setError('Please upload a PDF or DOCX file.');
      return;
    }

    // 1) Extract text locally (no network).
    setPhase('extracting');
    const extracted = await extractResumeText(file);
    if (!extracted.ok) {
      setPhase('error');
      setError(extracted.error);
      return;
    }

    // 2) Structure with AI (background owns the key).
    setPhase('structuring');
    const res = await sendToBackground({ type: 'PARSE_RESUME', text: extracted.value });
    if (res.type === 'PARSE_RESUME_RESULT' && res.result.ok) {
      setPhase('idle');
      onParsed(res.result.value);
    } else {
      setPhase('error');
      setError(
        res.type === 'PARSE_RESUME_RESULT' && !res.result.ok
          ? res.result.error
          : 'Failed to structure resume.',
      );
    }
  }

  const busy = phase === 'extracting' || phase === 'structuring';

  return (
    <div className="section">
      <div
        className={`dropzone ${dragOver ? 'over' : ''} ${busy ? 'busy' : ''}`}
        onClick={() => !busy && inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files[0];
          if (file) void handleFile(file);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />
        {phase === 'extracting' && <p>📄 Extracting text…</p>}
        {phase === 'structuring' && <p>🤖 Structuring with AI…</p>}
        {!busy && (
          <>
            <p className="dz-icon">⬆️</p>
            <p className="dz-title">Drop your resume here</p>
            <p className="muted">PDF or DOCX · max 8&nbsp;MB</p>
          </>
        )}
      </div>

      {error && <p className="error">{error}</p>}

      {resume && (
        <div className="resume-card">
          <div className="resume-card-head">
            <strong>
              {resume.firstName || '—'} {resume.lastName}
            </strong>
            <button className="link-btn" onClick={onCleared}>
              Clear
            </button>
          </div>
          <ul className="kv">
            <li><span>Email</span>{resume.email || '—'}</li>
            <li><span>Phone</span>{resume.phone || '—'}</li>
            <li><span>Location</span>{resume.location || '—'}</li>
            <li><span>Experience</span>{resume.workExperience.length} role(s)</li>
            <li><span>Education</span>{resume.education.length} entry(ies)</li>
            <li><span>Skills</span>{resume.skills.length}</li>
            <li><span>Certifications</span>{resume.certifications.length}</li>
          </ul>
        </div>
      )}
    </div>
  );
}
