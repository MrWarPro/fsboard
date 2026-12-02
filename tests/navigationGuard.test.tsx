import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { createAnalysisClient } from '../src/analysis/client';
import { EXAMPLES } from '../src/workspace/examples';
import { encodeWorkspace } from '../src/workspace/model';
import { useNavigationGuard } from '../src/workspace/useNavigationGuard';

vi.mock('../src/analysis/client', () => ({ createAnalysisClient: vi.fn() }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });
describe('unsaved workspace navigation', () => {
  it('cancels shared-link replacement and restores the previous URL without calling the loader', () => {
    window.history.replaceState(null, '', '/?view=board#board=original');
    const oldURL = location.href, load = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderHook(() => useNavigationGuard(true, load));
    window.history.replaceState(null, '', '/?view=board#board=incoming');
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href })));
    expect(load).not.toHaveBeenCalled(); expect(location.href).toBe(oldURL);
  });
  it('opens a confirmed snapshot and does not intercept unrelated hash navigation', () => {
    const load = vi.fn(), confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderHook(() => useNavigationGuard(true, load));
    window.history.replaceState(null, '', '/#board=incoming');
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(load).toHaveBeenCalledWith('#board=incoming');
    window.history.replaceState(null, '', '/#help');
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it('registers an unload guard only for dirty workspaces and removes it on cleanup', () => {
    const { rerender, unmount } = renderHook(({ dirty }) => useNavigationGuard(dirty, () => {}), { initialProps: { dirty: true } });
    const leave = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    expect(leave()).toBe(true);
    rerender({ dirty: false }); expect(leave()).toBe(false);
    rerender({ dirty: true }); unmount(); expect(leave()).toBe(false);
  });
});

it('keeps an untrusted snapshot static after making an editable copy', () => {
  vi.useFakeTimers();
  const analyze = vi.fn();
  vi.mocked(createAnalysisClient).mockReturnValue({ analyze, dispose: vi.fn() });
  const { workspace } = EXAMPLES[0];
  window.history.replaceState(null, '', '/#board=' + encodeWorkspace(workspace));
  render(<App />);
  act(() => vi.advanceTimersByTime(350));
  expect(analyze).toHaveBeenCalledExactlyOnceWith(workspace.files, 0, false);
  fireEvent.click(screen.getByRole('button', { name: 'Make a local copy' }));
  act(() => vi.advanceTimersByTime(350));
  expect(document.querySelector('#source-panel')).not.toBeNull();
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('opens Get started popover, closes on Escape, and loads a blank policy starter', () => {
  vi.useFakeTimers();
  const analyze = vi.fn();
  vi.mocked(createAnalysisClient).mockReturnValue({ analyze, dispose: vi.fn() });
  render(<App />);
  const trigger = screen.getByRole('button', { name: 'Get started' });
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Get started' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New blank policy' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy Spec for Your AI Agent' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Codex, Cursor & Antigravity setup/i })).toBeTruthy();

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Get started' })).toBeNull();

  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'New blank policy' }));
  expect(screen.queryByRole('dialog', { name: 'Get started' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'F# source Policy.fs' })).toBeTruthy();
});
