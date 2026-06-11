/**
 * In-page review overlay.
 *
 * This is the "Show review screen first" requirement made concrete. After the
 * AI maps fields, we render a draggable panel (inside a Shadow DOM so Workday's
 * CSS can't touch it) listing every proposed value with its confidence. Nothing
 * is written to the form until the user clicks "Fill approved fields", and the
 * panel makes it explicit that the extension never submits — the user clicks
 * Workday's own Submit button.
 *
 * The overlay is intentionally framework-free (vanilla DOM) so it stays tiny and
 * has zero chance of colliding with the host page's React runtime.
 */

import type { FieldMapping, ScannedField } from '@/utils/types';

export interface OverlayCallbacks {
  onToggle: (fieldId: string, approved: boolean) => void;
  onEdit: (fieldId: string, value: string) => void;
  onFill: () => void;
  onRescan: () => void;
  onClose: () => void;
}

const STYLE = `
:host { all: initial; }
.panel {
  position: fixed; top: 16px; right: 16px; width: 380px; max-height: 80vh;
  display: flex; flex-direction: column; z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: #ffffff; color: #0f172a; border: 1px solid #e2e8f0;
  border-radius: 12px; box-shadow: 0 20px 45px rgba(15,23,42,0.25); overflow: hidden;
}
.header {
  display: flex; align-items: center; gap: 8px; padding: 12px 14px;
  background: #0f172a; color: #fff; cursor: move; user-select: none;
}
.header h1 { font-size: 14px; font-weight: 600; margin: 0; flex: 1; }
.badge { font-size: 11px; background: #1e293b; padding: 2px 8px; border-radius: 999px; }
.icon-btn {
  background: transparent; border: none; color: #cbd5e1; cursor: pointer;
  font-size: 16px; line-height: 1; padding: 4px;
}
.icon-btn:hover { color: #fff; }
.body { overflow-y: auto; padding: 8px 10px; }
.row { border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; }
.row.low { border-color: #fca5a5; background: #fff7f7; }
.row-top { display: flex; align-items: center; gap: 8px; }
.row-top label { font-size: 12px; font-weight: 600; flex: 1; }
.conf { font-size: 11px; padding: 1px 6px; border-radius: 999px; color: #fff; }
.conf.high { background: #16a34a; } .conf.mid { background: #d97706; } .conf.low { background: #dc2626; }
.row input[type="text"] {
  width: 100%; margin-top: 6px; box-sizing: border-box; font-size: 12px;
  padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px;
}
.reason { font-size: 11px; color: #64748b; margin-top: 4px; }
.empty { font-size: 12px; color: #64748b; padding: 12px; text-align: center; }
.footer { padding: 10px 14px; border-top: 1px solid #e2e8f0; background: #f8fafc; }
.warn { font-size: 11px; color: #b45309; margin-bottom: 8px; display: flex; gap: 6px; }
.actions { display: flex; gap: 8px; }
.btn { flex: 1; font-size: 13px; font-weight: 600; padding: 8px 10px; border-radius: 8px; cursor: pointer; border: 1px solid transparent; }
.btn.primary { background: #2563eb; color: #fff; }
.btn.primary:hover { background: #1d4ed8; }
.btn.ghost { background: #fff; color: #334155; border-color: #cbd5e1; }
.btn.ghost:hover { background: #f1f5f9; }
.status { font-size: 11px; color: #475569; margin-top: 8px; text-align: center; min-height: 14px; }
`;

export class ReviewOverlay {
  private host: HTMLDivElement;
  private root: ShadowRoot;
  private fieldsById = new Map<string, ScannedField>();

  constructor(private callbacks: OverlayCallbacks) {
    this.host = document.createElement('div');
    this.host.setAttribute('data-waf-overlay', 'true');
    this.root = this.host.attachShadow({ mode: 'open' });
  }

  mount(): void {
    if (!this.host.isConnected) document.documentElement.appendChild(this.host);
  }

  unmount(): void {
    this.host.remove();
  }

  setStatus(text: string): void {
    const el = this.root.querySelector('.status');
    if (el) el.textContent = text;
  }

  /** Render (or re-render) the panel with the current mappings. */
  render(
    mappings: FieldMapping[],
    fieldsById: Map<string, ScannedField>,
    step: string,
  ): void {
    this.fieldsById = fieldsById;
    this.mount();

    const fillable = mappings.filter((m) => m.suggestedValue !== '' && m.resumePath);
    const approvedCount = mappings.filter((m) => m.approved).length;

    this.root.innerHTML = `
      <style>${STYLE}</style>
      <div class="panel" role="dialog" aria-label="Workday AI Autofill review">
        <div class="header" data-drag>
          <span>🤖</span>
          <h1>AI Autofill — Review</h1>
          <span class="badge">${step}</span>
          <button class="icon-btn" data-action="close" title="Close">✕</button>
        </div>
        <div class="body">${this.renderRows(fillable)}</div>
        <div class="footer">
          <div class="warn">⚠️ Review every value. This extension never submits — you click Submit yourself.</div>
          <div class="actions">
            <button class="btn ghost" data-action="rescan">Re-scan</button>
            <button class="btn primary" data-action="fill">Fill ${approvedCount} approved field${approvedCount === 1 ? '' : 's'}</button>
          </div>
          <div class="status"></div>
        </div>
      </div>`;

    this.bindEvents();
    this.makeDraggable();
  }

  private renderRows(mappings: FieldMapping[]): string {
    if (mappings.length === 0) {
      return `<div class="empty">No confident matches found on this step. Try re-scanning after the page finishes loading, or fill manually.</div>`;
    }
    return mappings
      .map((m) => {
        const field = this.fieldsById.get(m.fieldId);
        const label = escapeHtml(field?.label || field?.name || m.fieldId);
        const value = escapeHtml(m.suggestedLabel || m.suggestedValue);
        const confClass = m.confidence >= 0.85 ? 'high' : m.confidence >= 0.6 ? 'mid' : 'low';
        const rowClass = m.confidence < 0.6 ? 'row low' : 'row';
        const pct = Math.round(m.confidence * 100);
        return `
        <div class="${rowClass}" data-field="${m.fieldId}">
          <div class="row-top">
            <input type="checkbox" data-action="toggle" ${m.approved ? 'checked' : ''} aria-label="Approve ${label}"/>
            <label>${label}</label>
            <span class="conf ${confClass}">${pct}%</span>
          </div>
          <input type="text" data-action="edit" value="${value}" />
          <div class="reason">${escapeHtml(m.reason)}</div>
        </div>`;
      })
      .join('');
  }

  private bindEvents(): void {
    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () =>
      this.callbacks.onClose(),
    );
    this.root.querySelector('[data-action="rescan"]')?.addEventListener('click', () =>
      this.callbacks.onRescan(),
    );
    this.root.querySelector('[data-action="fill"]')?.addEventListener('click', () =>
      this.callbacks.onFill(),
    );

    this.root.querySelectorAll('.row').forEach((row) => {
      const fieldId = row.getAttribute('data-field')!;
      const checkbox = row.querySelector<HTMLInputElement>('[data-action="toggle"]');
      const text = row.querySelector<HTMLInputElement>('[data-action="edit"]');
      checkbox?.addEventListener('change', () =>
        this.callbacks.onToggle(fieldId, checkbox.checked),
      );
      text?.addEventListener('change', () =>
        this.callbacks.onEdit(fieldId, text.value),
      );
    });
  }

  private makeDraggable(): void {
    const handle = this.root.querySelector<HTMLElement>('[data-drag]');
    const panel = this.root.querySelector<HTMLElement>('.panel');
    if (!handle || !panel) return;

    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    const onMove = (e: MouseEvent) => {
      panel.style.left = `${originLeft + (e.clientX - startX)}px`;
      panel.style.top = `${originTop + (e.clientY - startY)}px`;
      panel.style.right = 'auto';
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    handle.addEventListener('mousedown', (e) => {
      const rect = panel.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      originLeft = rect.left;
      originTop = rect.top;
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
