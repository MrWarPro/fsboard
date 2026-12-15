import { useState, type RefObject } from 'react';
import { ArrowUpRight, Check, Copy, FilePlus, FolderInput, X } from 'lucide-react';
import type { Example } from '../workspace/examples';
import type { Workspace } from '../workspace/model';
import { CopyLiftSpec } from './CopyLiftSpec';

interface Props {
  reader: boolean;
  workspace: Workspace;
  example?: Example;
  dialogRef: RefObject<HTMLElement | null>;
  onClose(): void;
  onNewBlank(): void;
  onImport(): void;
  onTryExample?(): void;
}

const MCP_SNIPPET = `git clone https://github.com/mrwarpro/fsboard.git && cd fsboard && npm ci && npm run build:mcp
claude mcp add --transport stdio fsboard-mcp -- node /path/to/fsboard/output/mcp/fsboard-mcp.mjs`;

export function GuidePopover({
  reader,
  workspace,
  example,
  dialogRef,
  onClose,
  onNewBlank,
  onImport,
  onTryExample,
}: Props) {
  const [copiedMcp, setCopiedMcp] = useState(false);

  async function copyMcpCommand() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(MCP_SNIPPET);
      } else {
        const text = document.createElement('textarea');
        const focus = document.activeElement;
        text.value = MCP_SNIPPET;
        text.style.cssText = 'position:fixed;left:-9999px';
        document.body.append(text);
        try {
          text.select();
          if (!document.execCommand('copy')) throw new Error('Copy unavailable');
        } finally {
          text.remove();
          if (focus instanceof HTMLElement) focus.focus();
        }
      }
      setCopiedMcp(true);
      setTimeout(() => setCopiedMcp(false), 1500);
    } catch {
      /* Clipboard unavailable; the command remains selectable below. */
    }
  }

  return (
    <section
      ref={dialogRef}
      className="context-popover guide-popover"
      role="dialog"
      aria-label={reader ? 'About this snapshot' : 'Get started'}
    >
      <header className="popover-head">
        <span>{reader ? 'Shared snapshot' : 'Get started'}</span>
        <button type="button" className="icon-btn" aria-label="Close guide" onClick={onClose}>
          <X size={14} />
        </button>
      </header>

      {reader ? (
        <>
          <div className="context-readonly">
            <p className="context-question">{workspace.question}</p>
            <p>{workspace.notes}</p>
          </div>
          <p className="small-muted">
            Static read-only snapshot. Click <strong>Trust &amp; run scenarios</strong> to execute locally, or <strong>Make a local copy</strong> to edit.
          </p>
          <div className="guide-section">
            <CopyLiftSpec />
          </div>
          <p className="small-muted">
            Background essays on this pattern live at{' '}
            <a href="https://vinhtn.me/writing/" target="_blank" rel="noreferrer">
              vinhtn.me <ArrowUpRight size={11} aria-hidden="true" />
            </a>.
          </p>
        </>
      ) : (
        <>
          <div className="guide-section">
            <small className="guide-heading">1. Quick tour</small>
            <ul className="guide-list">
              <li>Click a scenario in <strong>Input</strong> to trace the active rail.</li>
              <li>Click <strong>Look inside</strong> on any stage to inspect its F# <code>match</code> arms.</li>
              <li>Edit the F# source (or <code>Limit %</code>) — cards and traces update locally.</li>
            </ul>
            {example && onTryExample && (
              <button
                type="button"
                className="text-btn guide-try-link"
                onClick={() => { onTryExample(); onClose(); }}
              >
                Try on {example.label}: jump to edit point <ArrowUpRight size={12} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="guide-section">
            <small className="guide-heading">2. Use your own policy</small>
            <div className="guide-actions">
              <button type="button" className="chip-btn" onClick={() => { onNewBlank(); onClose(); }}>
                <FilePlus size={12} aria-hidden="true" /> New blank policy
              </button>
              <button type="button" className="chip-btn" onClick={() => { onClose(); onImport(); }}>
                <FolderInput size={12} aria-hidden="true" /> Import .fs
              </button>
            </div>
            <CopyLiftSpec />
            <p className="small-muted">
              Give the spec and a C#, TypeScript, or F# decision function to Claude, Codex, or Cursor, then paste or import the <code>.fs</code> result.
            </p>
          </div>

          <div className="guide-section">
            <small className="guide-heading">3. Local agent (MCP &amp; WebMCP)</small>
            <div className="guide-code">
              <pre><code>{MCP_SNIPPET}</code></pre>
              <button
                type="button"
                className="icon-btn"
                aria-label="Copy MCP command"
                title={copiedMcp ? 'Copied MCP command' : 'Copy MCP command'}
                onClick={() => void copyMcpCommand()}
              >
                {copiedMcp ? <Check size={12} /> : <Copy size={12} />}
              </button>
            </div>
            <p className="small-muted">
              Set <code>FSBOARD_URL=https://fsboard.vinhtn.me/</code> if you want <code>export_board_url</code> to open the hosted web app instead of local <code>http://127.0.0.1:5222/</code>. Use only with source you trust and share links only with people allowed to view it.
            </p>
            <p className="small-muted">
              <a href="https://github.com/mrwarpro/fsboard/blob/main/mcp/SKILL.md" target="_blank" rel="noreferrer">
                Codex, Cursor &amp; Antigravity setup <ArrowUpRight size={11} aria-hidden="true" />
              </a>{' '}
              · WebMCP tools register automatically in compatible browsers.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
