import { handleApiRequest } from '../shared/api.ts';
import type { GendyRuntimeEnv } from '../shared/db.ts';

interface WorkerEnv extends GendyRuntimeEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Gendy Platform Worker is running.', { status: 200 });
  },
};
