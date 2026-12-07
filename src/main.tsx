import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyDocumentTheme, readStoredTheme, readSystemTheme, resolveTheme } from './theme';
import './styles.css';

applyDocumentTheme(resolveTheme(readStoredTheme(), readSystemTheme()));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
