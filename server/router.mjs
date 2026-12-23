const routes = [];

/**
 * @param {string} method
 * @param {string} pattern путь вида /api/articles/:id
 * @param {Function} handler async (ctx) => void
 * @param {{public?: boolean, rawBody?: boolean, skipPasswordGuard?: boolean}} options
 */
export function register(method, pattern, handler, options = {}) {
  const names = [];
  const source = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        names.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  routes.push({
    method: method.toUpperCase(),
    pattern,
    regex: new RegExp(`^${source}/?$`),
    names,
    handler,
    public: Boolean(options.public),
    rawBody: Boolean(options.rawBody),
    skipPasswordGuard: Boolean(options.skipPasswordGuard),
  });
}

export function matchRoute(method, pathname) {
  for (const route of routes) {
    if (route.method !== method.toUpperCase()) continue;
    const m = pathname.match(route.regex);
    if (!m) continue;
    const params = {};
    route.names.forEach((name, idx) => {
      try {
        params[name] = decodeURIComponent(m[idx + 1]);
      } catch {
        params[name] = m[idx + 1];
      }
    });
    return { route, params };
  }
  return null;
}

export function routeList() {
  return routes.map((r) => ({ method: r.method, pattern: r.pattern, public: r.public }));
}
