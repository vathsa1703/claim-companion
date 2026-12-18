// Serves the mock API from Vite's dev server. Never part of the production bundle.
import { mockApi } from './mockApi.js';

export function mockPlugin() {
  return {
    name: 'mock-api',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const type = req.headers['content-type'] ?? '';
        let body = null;
        if (chunks.length) {
          const wrapped = new Response(Buffer.concat(chunks), { headers: { 'content-type': type } });
          body = type.includes('json') ? await wrapped.json() : await wrapped.formData();
        }
        const answer = mockApi(req.method, '/api' + req.url, body);
        await new Promise((done) => setTimeout(done, Number(process.env.MOCK_DELAY ?? 300)));
        res.statusCode = answer.status;
        res.setHeader('content-type', answer.type ?? 'application/json');
        res.end(answer.type ? answer.body : answer.body === null ? undefined : JSON.stringify(answer.body));
      });
    },
  };
}
