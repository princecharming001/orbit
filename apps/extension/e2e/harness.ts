/** A bare sidebar for the end-to-end tests: the real bridge, held out for the test to call, and no design. */
import type { OrbitBridge, PanelState } from '../src/shared/bridge';
import { createRuntimeBridge } from '../src/shared/runtimeBridge';

const w = window as unknown as { bridge: OrbitBridge; last?: PanelState; seen: PanelState[] };
w.bridge = createRuntimeBridge();
w.seen = [];
w.bridge.subscribe((s) => {
  w.last = s;
  w.seen.push(s);
  document.getElementById('state')!.textContent = JSON.stringify(s, null, 1);
});
