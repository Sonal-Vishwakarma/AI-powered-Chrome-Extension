import { defineManifest } from '@crxjs/vite-plugin';

/**
 * Manifest V3 definition for Workday AI Autofill.
 *
 * Notes:
 * - `host_permissions` is intentionally scoped to Workday tenant domains
 *   (*.myworkdayjobs.com / *.myworkday.com) plus the OpenAI API endpoint.
 * - The content script is injected only on Workday hosts. Page-level detection
 *   in `content/detector.ts` decides whether the extension actually activates.
 * - No `tabs` permission is requested; we use `activeTab` + scoped host perms.
 */
export default defineManifest({
  manifest_version: 3,
  name: 'Workday AI Autofill',
  version: '1.0.0',
  description:
    'Parse your resume with AI and intelligently autofill Workday job applications. Never submits without your confirmation.',
  icons: {
    16: 'icons/icon-16.png',
    32: 'icons/icon-32.png',
    48: 'icons/icon-48.png',
    128: 'icons/icon-128.png',
  },
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'Workday AI Autofill',
    default_icon: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  content_scripts: [
    {
      matches: [
        'https://*.myworkdayjobs.com/*',
        'https://*.myworkday.com/*',
        'https://*.wd1.myworkdayjobs.com/*',
        'https://*.wd5.myworkdayjobs.com/*',
      ],
      js: ['src/content/index.ts'],
      run_at: 'document_idle',
      all_frames: true,
    },
  ],
  permissions: ['storage', 'activeTab', 'scripting'],
  host_permissions: [
    'https://*.myworkdayjobs.com/*',
    'https://*.myworkday.com/*',
    'https://api.openai.com/*',
    'https://api.groq.com/*',
  ],
  web_accessible_resources: [
    {
      // Bundled chunks (incl. the pdf.js worker emitted via a ?url import) that
      // may need to be reachable from the page context.
      resources: ['assets/*'],
      matches: ['https://*.myworkdayjobs.com/*', 'https://*.myworkday.com/*'],
    },
  ],
  content_security_policy: {
    extension_pages:
      "script-src 'self'; object-src 'self'; connect-src 'self' https://api.openai.com https://api.groq.com;",
  },
});
