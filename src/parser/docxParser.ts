/**
 * DOCX text extraction using mammoth.
 *
 * mammoth converts the document's XML body to plain text in-browser. We only
 * need the raw text (not styled HTML) to feed the AI, so we use extractRawText.
 */

import mammoth from 'mammoth';
import { createLogger } from '@/utils/logger';
import { err, ok, type Result } from '@/utils/types';

const log = createLogger('parser:docx');

export async function extractDocxText(file: File): Promise<Result<string>> {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const { value, messages } = await mammoth.extractRawText({ arrayBuffer });
    if (messages.length) log.debug('mammoth messages', messages);

    const text = value.replace(/\r\n/g, '\n').trim();
    if (!text) {
      return err('The DOCX file appears to be empty.');
    }
    return ok(text);
  } catch (error) {
    log.error('DOCX extraction failed', error);
    return err(
      `Could not read DOCX: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
