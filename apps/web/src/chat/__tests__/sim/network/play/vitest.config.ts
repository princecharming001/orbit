/**
 * The app's own test settings, with the compiled modules kept in ORBIT_PLAY_CACHE between runs: a played session
 * starts vitest again for every tool call, and nearly all of that time is compiling the app. play.sh drops the modules
 * whose source changed before each run.
 */
import type { ConfigEnv } from 'vite';
import app from '../../../../../../vite.config';

export default (env: ConfigEnv) => {
  const base = app(env);
  const cache = process.env.ORBIT_PLAY_CACHE;
  return {
    ...base,
    test: {
      ...base.test,
      ...(cache ? { server: { debug: { dumpModules: cache, loadDumppedModules: true } } } : {}),
    },
  };
};
