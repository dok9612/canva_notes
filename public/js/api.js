// Thin client for the local notes server.

async function call(method, url, body, init = {}) {
  const opts = { method, headers: {}, ...init };
  if (body instanceof Blob) {
    opts.body = body;
    opts.headers['Content-Type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch {
    throw new Error('Cannot reach the notes server. Is it still running?');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const q = (name) => `name=${encodeURIComponent(name)}`;

export const api = {
  pages: () => call('GET', '/api/pages'),
  page: (name) => call('GET', `/api/page?${q(name)}`),
  save: (name, content, keepalive = false) => call('PUT', `/api/page?${q(name)}`, { content }, { keepalive }),
  create: (name, after, content) => call('POST', '/api/page', { name, after, content }),
  rename: (from, to) => call('POST', '/api/page/rename', { from, to }),
  remove: (name) => call('DELETE', `/api/page?${q(name)}`),
  order: (order) => call('PUT', '/api/order', { order }),
  upload: (file) => call('POST', `/api/asset?${q(file.name || 'pasted')}`, file),
  settings: () => call('GET', '/api/settings'),
  saveSettings: (patch) => call('PUT', '/api/settings', patch),
};

export const fileUrl = (rel) => `/files/${rel.split('/').map(encodeURIComponent).join('/')}`;
export const embedUrl = (rel) => `/embed/${rel.split('/').map(encodeURIComponent).join('/')}`;
