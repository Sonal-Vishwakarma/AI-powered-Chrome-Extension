import { useEffect, useState } from 'react';
import { ResumeUpload } from './components/ResumeUpload';
import { Settings } from './components/Settings';
import { ReviewScreen } from './components/ReviewScreen';
import { StatusBar } from './components/StatusBar';
import {
  getActiveTab,
  sendToBackground,
} from '@/utils/messaging';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ResumeData,
} from '@/utils/types';

type Tab = 'resume' | 'autofill' | 'settings';

export function App() {
  const [tab, setTab] = useState<Tab>('resume');
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [resume, setResume] = useState<ResumeData | null>(null);
  const [onWorkday, setOnWorkday] = useState(false);
  const [loading, setLoading] = useState(true);

  // Load persisted state once on open.
  useEffect(() => {
    void (async () => {
      const settingsRes = await sendToBackground({ type: 'GET_SETTINGS' });
      if (settingsRes.type === 'GET_SETTINGS_RESULT') setSettings(settingsRes.settings);

      const resumeRes = await sendToBackground({ type: 'GET_RESUME' });
      if (resumeRes.type === 'GET_RESUME_RESULT') setResume(resumeRes.resume);

      const tabInfo = await getActiveTab();
      const url = tabInfo?.url ?? '';
      setOnWorkday(/myworkdayjobs\.com|myworkday\.com/i.test(url));

      // Land on the most useful tab for the situation.
      if (!settingsRes || (settingsRes.type === 'GET_SETTINGS_RESULT' && !settingsRes.settings.openAiApiKey)) {
        setTab('settings');
      } else if (resumeRes.type === 'GET_RESUME_RESULT' && resumeRes.resume) {
        setTab('autofill');
      }
      setLoading(false);
    })();
  }, []);

  const handleSettingsSaved = (next: ExtensionSettings) => setSettings(next);
  const handleResumeParsed = (next: ResumeData) => {
    setResume(next);
    setTab('autofill');
  };

  // Actually remove the resume from storage (not just local state) so it does
  // not reappear after a reload.
  const handleResumeCleared = () => {
    void sendToBackground({ type: 'CLEAR_RESUME' });
    setResume(null);
  };

  // Full reset: wipe storage, then refresh local state to the returned defaults.
  const handleResetAll = (defaults: ExtensionSettings) => {
    setSettings(defaults);
    setResume(null);
    setTab('settings');
  };

  return (
    <div className="app">
      <header className="app-header">
        <span className="logo">🤖</span>
        <div>
          <h1>Workday AI Autofill</h1>
          <p className="subtitle">AI-mapped — never auto-submits</p>
        </div>
      </header>

      <nav className="tabs">
        <button className={tab === 'resume' ? 'active' : ''} onClick={() => setTab('resume')}>
          Resume
        </button>
        <button className={tab === 'autofill' ? 'active' : ''} onClick={() => setTab('autofill')}>
          Autofill
        </button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
          Settings
        </button>
      </nav>

      <main className="app-body">
        {loading ? (
          <p className="muted center">Loading…</p>
        ) : tab === 'resume' ? (
          <ResumeUpload
            resume={resume}
            hasApiKey={Boolean(settings.openAiApiKey)}
            onParsed={handleResumeParsed}
            onCleared={handleResumeCleared}
            onNeedKey={() => setTab('settings')}
          />
        ) : tab === 'autofill' ? (
          <ReviewScreen resume={resume} onWorkday={onWorkday} onNeedResume={() => setTab('resume')} />
        ) : (
          <Settings
            settings={settings}
            hasResume={Boolean(resume)}
            onSaved={handleSettingsSaved}
            onResumeCleared={handleResumeCleared}
            onReset={handleResetAll}
          />
        )}
      </main>

      <StatusBar onWorkday={onWorkday} hasResume={Boolean(resume)} hasKey={Boolean(settings.openAiApiKey)} />
    </div>
  );
}
