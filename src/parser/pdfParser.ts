/**
 * PDF text extraction using pdf.js (pdfjs-dist).
 *
 * Runs entirely in the popup context (no network, no server). The pdf.js worker
 * is bundled and referenced via a web-accessible URL so extraction stays fast
 * and off the main thread.
 */

import * as pdfjsLib from 'pdfjs-dist';
// Vite resolves this to a hashed asset URL at build time.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createLogger } from '@/utils/logger';
import { err, ok, type Result } from '@/utils/types';

const log = createLogger('parser:pdf');

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/** Extract concatenated text from every page of a PDF. */
export async function extractPdfText(file: File): Promise<Result<string>> {
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjsLib.getDocument({ data }).promise;
    log.debug(`PDF has ${doc.numPages} page(s)`);

    const pages: string[] = [];
    const links = new Set<string>();
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();

      // pdf.js returns positioned text items; we reconstruct rough line breaks
      // by tracking the vertical position so the AI sees a readable layout.
      let lastY: number | null = null;
      const lineParts: string[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const y = item.transform[5] as number;
        if (lastY !== null && Math.abs(y - lastY) > 2) {
          lineParts.push('\n');
        }
        lineParts.push(item.str);
        if ('hasEOL' in item && item.hasEOL) lineParts.push('\n');
        lastY = y;
      }
      pages.push(lineParts.join(' ').replace(/[ \t]+/g, ' '));

      // Resumes usually hyperlink LinkedIn/GitHub — the URL lives in link
      // annotations, not the visible text. Collect them so both the regex and
      // AI parsers can see them.
      try {
        const annotations = (await page.getAnnotations()) as Array<{
          url?: string;
          unsafeUrl?: string;
        }>;
        for (const a of annotations) {
          const url = a.url ?? a.unsafeUrl;
          if (url && /^https?:\/\//i.test(url)) links.add(url);
        }
      } catch {
        // Annotation extraction is best-effort; ignore failures.
      }
    }

    let text = pages.join('\n\n').trim();
    if (!text) {
      return err(
        'No selectable text found in the PDF. It may be a scanned image — try a text-based PDF or DOCX.',
      );
    }

    // Append any discovered hyperlinks so URL-only fields (LinkedIn/GitHub) are
    // recoverable even when their visible text was just "LinkedIn".
    if (links.size) {
      text += `\n\nLinks: ${Array.from(links).join('  ')}`;
    }
    return ok(text);
  } catch (error) {
    log.error('PDF extraction failed', error);
    return err(
      `Could not read PDF: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
