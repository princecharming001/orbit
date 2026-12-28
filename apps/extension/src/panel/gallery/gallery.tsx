/** ?state=<name> draws one state as the sidebar does; without it, every state in a frame of its own. */
import { useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Panel } from '../Panel';
import '../panel.css';
import { SCENES, type Scene } from './scenes';

function One({ scene }: { scene: Scene }) {
  const bridge = useMemo(scene.bridge, [scene]);
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of scene.press ?? []) {
        let el: HTMLElement | null = null;
        while (live && !el) {
          await new Promise((r) => setTimeout(r, 50));
          el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        }
        if (live) el?.click();
      }
      if (live) document.body.dataset.done = 'true';
    })();
    return () => {
      live = false;
    };
  }, [scene]);
  return <Panel bridge={bridge} />;
}

const name = new URLSearchParams(location.search).get('state');
const scene = name ? SCENES[name] : undefined;
createRoot(document.getElementById('root')!).render(
  scene ? (
    <One scene={scene} />
  ) : (
    <div className="flex flex-wrap gap-6 bg-canvas-2 p-6">
      {Object.keys(SCENES).map((s) => (
        <figure key={s}>
          <figcaption className="mb-2 text-[13px] font-medium">{s}</figcaption>
          <iframe title={s} src={`?state=${s}`} width={360} height={720} className="border border-line" />
        </figure>
      ))}
    </div>
  ),
);
