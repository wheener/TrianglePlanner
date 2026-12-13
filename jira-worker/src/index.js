/**
 * Minimal CORS proxy for Jira Cloud REST API v3 (for TrianglePlanner on GitHub Pages).
 * Restricts origins to ALLOWED_ORIGINS and only allows HTTPS *.atlassian.net targets.
 */
const ALLOWED_PATH_PREFIXES = ['/rest/api/3/myself', '/rest/api/3/search/jql', '/rest/api/3/issue/'];

function corsHeaders(origin, allowedOrigins) {
  const allowed = allowedOrigins.includes(origin) ? origin : '';
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': allowed } : {}),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Jira-Base-Url',
    'Vary': 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const allowedOrigins = (env.ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const origin = request.headers.get('Origin') || '';
    const headers = corsHeaders(origin, allowedOrigins);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (origin && !allowedOrigins.includes(origin)) {
      return new Response(JSON.stringify({ detail: 'Forbidden origin' }), {
        status: 403,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    const jiraBase = (request.headers.get('X-Jira-Base-Url') || '').replace(/\/+$/, '');
    let parsedBase;
    try {
      parsedBase = new URL(jiraBase);
    } catch {
      return new Response(JSON.stringify({ detail: 'Missing or invalid X-Jira-Base-Url header' }), {
        status: 400,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    if (parsedBase.protocol !== 'https:' || !parsedBase.hostname.endsWith('.atlassian.net')) {
      return new Response(JSON.stringify({ detail: 'Only HTTPS *.atlassian.net Jira Cloud URLs are allowed' }), {
        status: 400,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    const reqUrl = new URL(request.url);
    if (!ALLOWED_PATH_PREFIXES.some(p => reqUrl.pathname.startsWith(p))) {
      return new Response(JSON.stringify({ detail: 'Disallowed Jira endpoint' }), {
        status: 403,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    const targetUrl = `${jiraBase}${reqUrl.pathname}${reqUrl.search}`;
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: {
        Authorization: request.headers.get('Authorization') || '',
        Accept: 'application/json',
        ...(request.headers.get('Content-Type') ? { 'Content-Type': request.headers.get('Content-Type') } : {}),
      },
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    });

    const outHeaders = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(headers)) outHeaders.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  },
};
