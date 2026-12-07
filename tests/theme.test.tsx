import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { createAnalysisClient } from '../src/analysis/client';
import { THEME_STORAGE_KEY } from '../src/theme';

vi.mock('../src/analysis/client', () => ({ createAnalysisClient: vi.fn() }));

type MatchMediaMock = {
  setLight: (light: boolean) => void;
};

function installMatchMedia(initialLight: boolean): MatchMediaMock {
  let matches = initialLight;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      get matches() { return query === '(prefers-color-scheme: light)' ? matches : !matches; },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
      removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
      addListener: (cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
      removeListener: (cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
      dispatchEvent: () => true,
    })),
  });
  return {
    setLight(next: boolean) {
      matches = next;
      const event = { matches: next, media: '(prefers-color-scheme: light)' } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  vi.restoreAllMocks();
});

describe('FsBoard theme preference (system default + light + dark)', () => {
  it('defaults to system theme and tracks live OS color-scheme changes', () => {
    vi.mocked(createAnalysisClient).mockReturnValue({ analyze: vi.fn(), dispose: vi.fn() });
    const media = installMatchMedia(true);

    const { container } = render(<App />);
    const root = container.querySelector('.board-app')!;
    const systemBtn = screen.getByRole('button', { name: 'System theme' });
    const lightBtn = screen.getByRole('button', { name: 'Light theme' });
    const darkBtn = screen.getByRole('button', { name: 'Dark theme' });

    expect(systemBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false');
    expect(darkBtn.getAttribute('aria-pressed')).toBe('false');
    expect(root.classList.contains('theme-light')).toBe(true);
    expect(root.getAttribute('data-theme-preference')).toBe('system');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();

    act(() => media.setLight(false));
    expect(root.classList.contains('theme-dark')).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('switches to explicit dark and light themes, persists choice, and ignores OS changes until reset to system', () => {
    vi.mocked(createAnalysisClient).mockReturnValue({ analyze: vi.fn(), dispose: vi.fn() });
    const media = installMatchMedia(true);

    const { container } = render(<App />);
    const root = container.querySelector('.board-app')!;

    fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }));
    expect(root.classList.contains('theme-dark')).toBe(true);
    expect(root.getAttribute('data-theme-preference')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    act(() => media.setLight(true));
    expect(root.classList.contains('theme-dark')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Light theme' }));
    expect(root.classList.contains('theme-light')).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => media.setLight(false));
    expect(root.classList.contains('theme-light')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'System theme' }));
    expect(root.classList.contains('theme-dark')).toBe(true);
    expect(root.getAttribute('data-theme-preference')).toBe('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('restores stored preference and falls back to system on invalid stored values', () => {
    vi.mocked(createAnalysisClient).mockReturnValue({ analyze: vi.fn(), dispose: vi.fn() });
    installMatchMedia(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');

    const { container, unmount } = render(<App />);
    expect(container.querySelector('.board-app')!.classList.contains('theme-light')).toBe(true);
    expect(screen.getByRole('button', { name: 'Light theme' }).getAttribute('aria-pressed')).toBe('true');
    unmount();

    window.localStorage.setItem(THEME_STORAGE_KEY, 'invalid-mode');
    const second = render(<App />);
    expect(second.container.querySelector('.board-app')!.classList.contains('theme-dark')).toBe(true);
    expect(screen.getByRole('button', { name: 'System theme' }).getAttribute('aria-pressed')).toBe('true');
  });
});
