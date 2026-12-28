import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createRuntimeBridge } from '../shared/runtimeBridge';
import { Panel } from './Panel';
import './panel.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Panel bridge={createRuntimeBridge()} />
  </StrictMode>,
);
