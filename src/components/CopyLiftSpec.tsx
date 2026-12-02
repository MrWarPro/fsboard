import { useState } from 'react';
import { Copy } from 'lucide-react';

const specUrl = `${import.meta.env.BASE_URL}lift-spec.md`;

export function CopyLiftSpec() {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function copy() {
    setBusy(true);
    setStatus('');
    try {
      const response = await fetch(specUrl);
      if (!response.ok) throw new Error('Spec unavailable');
      const spec = await response.text();
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(spec);
      } else {
        const text = document.createElement('textarea');
        const focus = document.activeElement;
        text.value = spec;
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
      setStatus('Spec copied.');
    } catch {
      setStatus('Open the spec to copy it.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="pg-lift-spec">
    <button type="button" className="chip-btn" disabled={busy} onClick={() => void copy()}><Copy size={12} /> Copy Spec for Your AI Agent</button>
    <a href={specUrl} target="_blank" rel="noreferrer">View spec</a>
    <span role="status">{status}</span>
  </div>;
}
