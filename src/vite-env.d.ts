/// <reference types="vite/client" />

// pdf.js ships its worker as an ESM file we import with Vite's ?url suffix.
declare module '*?url' {
  const url: string;
  export default url;
}

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly VITE_DEFAULT_OPENAI_MODEL?: string;
  readonly VITE_DEV_OPENAI_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
