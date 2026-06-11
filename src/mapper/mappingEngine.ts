/**
 * Mapping orchestrator (content-side).
 *
 * Bridges the scanner (DOM) and the AI semantic mapper (background). It does NOT
 * call OpenAI directly — content scripts must never hold the API key. Instead it
 * forwards scanned fields to the background worker over the typed message bus
 * and returns validated mappings.
 *
 * Keeping this as a thin coordinator means the heavy AI logic stays in one
 * place (background) while the content script owns everything DOM-related.
 */

import { FieldRegistry } from './fieldScanner';
import { sendToBackground } from '@/utils/messaging';
import { getResume } from '@/utils/storage';
import { createLogger } from '@/utils/logger';
import {
  err,
  ok,
  type FieldMapping,
  type Result,
  type ScannedField,
  type WorkdayStep,
} from '@/utils/types';

const log = createLogger('mapper:engine');

export class MappingEngine {
  readonly registry = new FieldRegistry();
  private lastFields: ScannedField[] = [];

  /** Scan the current page (or subtree) for fillable fields. */
  scan(root: ParentNode = document, step: WorkdayStep = 'unknown'): ScannedField[] {
    this.lastFields = this.registry.scan(root, step);
    return this.lastFields;
  }

  get fields(): ScannedField[] {
    return this.lastFields;
  }

  /**
   * Request AI mappings for the most recent scan. Returns one mapping per field;
   * unmatched / low-confidence fields come back with resumePath:null so the
   * review UI can show them as "needs attention".
   */
  async mapCurrent(): Promise<Result<FieldMapping[]>> {
    if (this.lastFields.length === 0) {
      return ok([]);
    }
    const resume = await getResume();
    if (!resume) {
      return err('No resume saved yet. Upload one in the popup first.');
    }

    log.info(`Requesting AI mapping for ${this.lastFields.length} fields`);
    const response = await sendToBackground({
      type: 'MAP_FIELDS',
      fields: this.lastFields,
      resume,
    });

    if (response.type === 'MAP_FIELDS_RESULT') return response.result;
    if (response.type === 'GENERIC_ERROR') return err(response.error);
    return err('Unexpected response from background while mapping fields.');
  }
}
