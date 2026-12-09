/**
 * Safe, opt-in best-practice transformations.
 *
 * Every fix is deterministic, reviewable and returns a diff for approval.
 * Environment-specific advice (logging destinations, maxconn sizing, TLS
 * certificate paths) is exposed as a checklist rather than silently changed.
 */

import { stampWorkbenchChange } from './change.js';
import {
  applyEdits,
  ensureTrailingNewline,
  indentOf,
  routeInsertionLine,
} from './edit.js';
import { parseConfig, effectiveTimeout } from './parser.js';

const STRONG_MIN = new Set(['TLSv1.2', 'TLSv1.3']);

const BASELINE_SECURITY_HEADERS = [
  { name: 'X-Content-Type-Options', value: 'nosniff' },
  { name: 'X-Frame-Options', value: 'DENY' },
  { name: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { name: 'Permissions-Policy', value: '"camera=(), microphone=(), geolocation=()"' },
];
const HSTS_HEADER = { name: 'Strict-Transport-Security', value: '"max-age=31536000"' };

function responseHeaderNames(frontend) {
  const names = new Set();
  for (const item of frontend.items) {
    if (!['http-response', 'http-after-response'].includes(item.keyword)) continue;
    if (!['set-header', 'add-header'].includes(item.action)) continue;
    const name = item.actionArgs?.[1];
    if (name) names.add(String(name).toLowerCase());
  }
  return names;
}

export function requiredSecurityHeaders(frontend) {
  return frontend.binds.some((bind) => bind.ssl)
    ? [...BASELINE_SECURITY_HEADERS, HSTS_HEADER]
    : [...BASELINE_SECURITY_HEADERS];
}

export function missingSecurityHeaders(frontend) {
  const present = responseHeaderNames(frontend);
  return requiredSecurityHeaders(frontend)
    .filter((header) => !present.has(header.name.toLowerCase()));
}

export function frontendsMissingSecurityHeaders(model) {
  return model.frontends.filter((frontend) =>
    frontend.effectiveMode === 'http' &&
    frontend.binds.length > 0 &&
    missingSecurityHeaders(frontend).length > 0
  );
}

export function effectiveServerSsl(backend, server, defaults) {
  if (server?.flags?.has('ssl')) return true;
  if (server?.flags?.has('no-ssl')) return false;
  let enabled = false;
  for (const section of [defaults, backend].filter(Boolean)) {
    for (const item of section.items.filter((entry) => entry.keyword === 'default-server')) {
      for (const arg of item.args) {
        if (arg === 'ssl') enabled = true;
        else if (arg === 'no-ssl') enabled = false;
      }
    }
  }
  return enabled;
}

export function effectiveServerCheck(backend, server, defaults) {
  if (server?.flags?.has('check')) return true;
  if (server?.flags?.has('no-check')) return false;
  let enabled = false;
  for (const section of [defaults, backend].filter(Boolean)) {
    for (const item of section.items.filter((entry) => entry.keyword === 'default-server')) {
      for (const arg of item.args) {
        if (arg === 'check') enabled = true;
        else if (arg === 'no-check') enabled = false;
      }
    }
  }
  return enabled;
}

export function effectiveServerVerify(backend, server, defaults) {
  if (server?.options?.verify) return String(server.options.verify);
  let verify = '';
  for (const section of [defaults, backend].filter(Boolean)) {
    for (const item of section.items.filter((entry) => entry.keyword === 'default-server')) {
      const index = item.args.indexOf('verify');
      if (index >= 0) verify = String(item.args[index + 1] || '');
    }
  }
  return verify;
}

function globalSection(model) {
  return model.global || model.sections.find((section) => section.type === 'global') || null;
}

function sslBinds(model) {
  return model.frontends.flatMap((section) =>
    section.binds.filter((bind) => bind.ssl).map((bind) => ({ section, bind })),
  );
}

function bindOptions(model) {
  const global = globalSection(model);
  const item = global?.items.find((entry) => entry.keyword === 'ssl-default-bind-options');
  return { item, args: item ? [...item.args] : [] };
}

function effectiveTlsBaseline(model) {
  if (sslBinds(model).length === 0) return true;
  const { args } = bindOptions(model);
  const minIndex = args.indexOf('ssl-min-ver');
  const min = minIndex >= 0 ? args[minIndex + 1] : null;
  const implicitMin = args.includes('no-sslv3') && args.includes('no-tlsv10') && args.includes('no-tlsv11');
  const tickets = args.includes('no-tls-tickets');
  const allBindsExplicit = sslBinds(model).every(({ bind }) => {
    const bindMin = bind.options['ssl-min-ver'];
    return bindMin && STRONG_MIN.has(bindMin) && bind.options['no-tls-tickets'];
  });
  return ((min && STRONG_MIN.has(min)) || implicitMin || allBindsExplicit) && tickets;
}

function rawWithoutComment(item) {
  return item.raw.replace(/\s+#.*$/, '').trimEnd();
}

export function effectiveHttpCheck(model, backend) {
  const disabled = backend.items.some(
    (item) => item.keyword === 'no option' && item.value === 'httpchk',
  );
  if (disabled) return null;

  const own = backend.items.find(
    (item) => item.keyword === 'option' && item.value === 'httpchk',
  );
  if (own) return own;

  return model.defaults[0]?.items.find(
    (item) => item.keyword === 'option' && item.value === 'httpchk',
  ) || null;
}

function hasExplicitHttpCheckRequest(model, backend) {
  const items = [...backend.items, ...(model.defaults[0]?.items || [])];
  return items.some(
    (item) => item.keyword === 'http-check' && item.action === 'send',
  );
}

/**
 * A bare `option httpchk` sends `OPTIONS / HTTP/1.0`. Many applications answer
 * that with 401/404/405, which HAProxy treats as a failed check. Enabling
 * `check` on such a backend can therefore mark a healthy single-server app
 * DOWN. Only auto-enable checks when the request is explicit.
 */
export function isBareHttpCheck(model, backend) {
  const httpchk = effectiveHttpCheck(model, backend);
  if (!httpchk) return false;
  const explicitRequest = httpchk.args.length > 1;
  return !explicitRequest && !hasExplicitHttpCheckRequest(model, backend);
}

export function isBareHttpCheckBackend(model, backendName) {
  const backend = model.backends.find((entry) => entry.name === backendName);
  return Boolean(backend && isBareHttpCheck(model, backend));
}

export function bareHttpCheckBackends(model) {
  return model.backends.filter((backend) => backend.servers.length > 0 && isBareHttpCheck(model, backend));
}

const HTTP_CHECK_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function validateHttpHealthCheckOptions(options = {}) {
  const errors = [];
  const method = String(options.method || 'GET').toUpperCase();
  const uri = String(options.uri || '').trim();
  const status = String(options.status || '').trim();
  const host = String(options.host || '').trim();
  const inter = String(options.inter || '').trim();
  const fall = String(options.fall || '').trim();
  const rise = String(options.rise || '').trim();
  const timeoutCheck = String(options.timeoutCheck || '').trim();

  if (!HTTP_CHECK_METHODS.has(method)) {
    errors.push('Method must be GET, HEAD or OPTIONS.');
  }
  if (!uri) {
    errors.push('Path is required.');
  } else if (method === 'OPTIONS' && uri === '*') {
    // OPTIONS * is a valid HAProxy health-check request.
  } else if (!uri.startsWith('/')) {
    errors.push('Path must start with "/" (or use "*" with OPTIONS).');
  } else if (/\s/.test(uri)) {
    errors.push('Path must not contain whitespace.');
  }
  if (!/^[1-5]\d{2}(?:[-,][1-5]\d{2})*$/.test(status)) {
    errors.push('Expected status must be a code such as 200, 204 or 200-299.');
  }
  if (host && !/^[A-Za-z0-9._:\[\]-]+$/.test(host)) {
    errors.push('Host header contains invalid characters.');
  }
  for (const [label, value] of [['Interval', inter], ['Check timeout', timeoutCheck]]) {
    if (!/^\d+(?:\.\d+)?(?:ms|s|m|h|d)?$/i.test(value) || Number.parseFloat(value) <= 0) {
      errors.push(`${label} must be a positive duration such as 5s or 300ms.`);
    }
  }
  for (const [label, value] of [['Fall', fall], ['Rise', rise]]) {
    if (!/^\d+$/.test(value) || Number(value) < 1) {
      errors.push(`${label} must be a positive integer.`);
    }
  }
  return errors;
}

export function applyTlsBaseline(text, model) {
  const global = globalSection(model);
  const { item, args } = bindOptions(model);
  const nextArgs = [...args];

  const minIndex = nextArgs.indexOf('ssl-min-ver');
  if (minIndex >= 0) {
    if (!STRONG_MIN.has(nextArgs[minIndex + 1])) nextArgs.splice(minIndex, 2, 'ssl-min-ver', 'TLSv1.2');
  } else {
    nextArgs.push('ssl-min-ver', 'TLSv1.2');
  }
  if (!nextArgs.includes('no-tls-tickets')) nextArgs.push('no-tls-tickets');

  const line = `${item ? indentOf(item.raw) : '\t'}ssl-default-bind-options ${nextArgs.join(' ')}`;

  if (item) {
    if (item.args.join(' ') === nextArgs.join(' ')) return { text, summary: 'TLS baseline already present.' };
    return {
      text: ensureTrailingNewline(applyEdits(text, [{ type: 'replace', line: item.line, text: line }])),
      summary: 'Updated global ssl-default-bind-options to TLS 1.2 minimum and disabled TLS tickets.',
    };
  }

  if (!global) {
    return {
      text: ensureTrailingNewline(`global\n${line}\n\n${text.replace(/^\s+/, '')}`),
      summary: 'Added a global section with a TLS baseline.',
    };
  }

  const updated = applyEdits(text, [{ type: 'insert', line: global.endLine + 1, lines: [line] }]);
  return {
    text: ensureTrailingNewline(updated),
    summary: 'Added a TLS 1.2 minimum and disabled TLS tickets in global.',
  };
}

export function applyTimeouts(text, model) {
  const defaults = model.defaults[0];
  if (!defaults) return { text, summary: 'No defaults section to update.' };
  const needed = [];
  const proxyTimeout = (name) => effectiveTimeout(model, defaults, name);
  if (!proxyTimeout('connect')) needed.push(['connect', '5s']);
  if (!proxyTimeout('client')) needed.push(['client', '30s']);
  if (!proxyTimeout('server')) needed.push(['server', '30s']);
  const hasHttp = model.sections.some(
    (section) => ['frontend', 'backend', 'listen'].includes(section.type) && section.effectiveMode === 'http',
  );
  if (hasHttp && !proxyTimeout('http-request')) needed.push(['http-request', '10s']);
  if (hasHttp && !proxyTimeout('http-keep-alive')) needed.push(['http-keep-alive', '30s']);
  if (needed.length === 0) return { text, summary: 'Core timeouts already present.' };

  const insertion = needed.map(([name, value]) => `\ttimeout ${name} ${value}`);
  const updated = applyEdits(text, [{ type: 'insert', line: defaults.endLine + 1, lines: insertion }]);
  return {
    text: ensureTrailingNewline(updated),
    summary: `Added ${needed.map(([name, value]) => `timeout ${name} ${value}`).join(', ')} to defaults.`,
  };
}

export function applyServerChecks(text, model) {
  const edits = [];
  let added = 0;
  const skipped = [];
  for (const backend of model.backends) {
    const hasUnchecked = backend.items.some(
      (item) => item.keyword === 'server' && item.server && !effectiveServerCheck(backend, item.server, model.defaults[0]),
    );
    if (hasUnchecked && isBareHttpCheck(model, backend)) {
      skipped.push(backend.name);
      continue;
    }
    for (const item of backend.items) {
      if (item.keyword !== 'server' || !item.server) continue;
      if (effectiveServerCheck(backend, item.server, model.defaults[0])) continue;
      const indent = indentOf(model.lines[item.line - 1] || '');
      const raw = `${indent}${rawWithoutComment(item)}`;
      const suffix = item.comment ? ` # ${item.comment}` : '';
      edits.push({
        type: 'replace',
        line: item.line,
        text: `${raw} check inter 5s fall 3 rise 3${suffix}`,
      });
      added += 1;
    }
  }
  if (edits.length === 0) {
    return {
      text,
      summary: skipped.length
        ? `No checks added. ${skipped.join(', ')} use a bare option httpchk; configure an explicit health request first.`
        : 'All servers already have health checks.',
    };
  }
  const skippedNote = skipped.length
    ? ` Skipped ${skipped.length} backend${skipped.length === 1 ? '' : 's'} with bare option httpchk: ${skipped.join(', ')}.`
    : '';
  return {
    text: ensureTrailingNewline(applyEdits(text, edits)),
    summary: `Enabled health checks on ${added} server${added === 1 ? '' : 's'} (inter 5s, fall 3, rise 3).${skippedNote}`,
  };
}

/**
 * Apply a guided HTTP health check to one backend.
 *
 * The editor is intentionally conservative: it never overwrites an existing
 * `http-check expect` rule, never removes `option httpchk`, and only adds
 * `check` to servers that do not already have it.
 */
export function applyHttpHealthCheck(text, model, backendName, options = {}) {
  const backend = model.backends.find((entry) => entry.name === backendName);
  if (!backend) {
    return { text, summary: '', errors: [`Backend "${backendName}" was not found.`] };
  }
  if (backend.servers.length === 0) {
    return { text, summary: '', errors: [`Backend "${backendName}" has no servers.`] };
  }

  const errors = validateHttpHealthCheckOptions(options);
  if (errors.length > 0) return { text, summary: '', errors };

  const method = String(options.method || 'GET').toUpperCase();
  const uri = String(options.uri || '/health').trim();
  const status = String(options.status || '200').trim();
  const host = String(options.host || '').trim();
  const inter = String(options.inter || '5s').trim();
  const fall = String(options.fall || '3').trim();
  const rise = String(options.rise || '3').trim();
  const timeoutCheck = String(options.timeoutCheck || '3s').trim();
  const checkSsl = Boolean(options.checkSsl);

  const directExpect = backend.items.find(
    (item) => item.keyword === 'http-check' && item.action === 'expect',
  );
  if (directExpect && directExpect.args[1] !== 'status') {
    return {
      text,
      summary: '',
      errors: ['This backend already has a custom `http-check expect` rule. Edit it manually instead of using the guided editor.'],
    };
  }

  const edits = [];
  const inserted = [];
  const firstItem = backend.items[0];
  const indent = firstItem
    ? indentOf(model.lines[firstItem.line - 1] || '')
    : '\t';
  const firstServer = backend.items.find(
    (item) => item.keyword === 'server' || item.keyword === 'server-template',
  );
  const insertAt = firstServer ? firstServer.line : backend.endLine + 1;

  const directHttpchk = backend.items.find(
    (item) => item.keyword === 'option' && item.value === 'httpchk',
  );
  if (directHttpchk) {
    const comment = directHttpchk.comment ? ` # ${directHttpchk.comment}` : '';
    edits.push({
      type: 'replace',
      line: directHttpchk.line,
      text: `${indent}option httpchk ${method} ${uri}${comment}`,
    });
  } else {
    // This also overrides an inherited bare `option httpchk` from defaults.
    inserted.push(`${indent}option httpchk ${method} ${uri}`);
  }

  if (host) {
    const hasSend = [...backend.items, ...(model.defaults[0]?.items || [])]
      .some((item) => item.keyword === 'http-check' && item.action === 'send');
    if (!hasSend) inserted.push(`${indent}http-check send hdr Host ${host}`);
  }

  if (directExpect) {
    const comment = directExpect.comment ? ` # ${directExpect.comment}` : '';
    edits.push({
      type: 'replace',
      line: directExpect.line,
      text: `${indent}http-check expect status ${status}${comment}`,
    });
  } else {
    inserted.push(`${indent}http-check expect status ${status}`);
  }

  const directCheckTimeout = backend.items.find(
    (item) => item.keyword === 'timeout' && item.timeoutName === 'check',
  );
  if (!directCheckTimeout) inserted.push(`${indent}timeout check ${timeoutCheck}`);

  if (inserted.length > 0) {
    edits.push({ type: 'insert', line: insertAt, lines: inserted });
  }

  let added = 0;
  for (const item of backend.items) {
    if (item.keyword !== 'server' || !item.server) continue;
    if (effectiveServerCheck(backend, item.server, model.defaults[0])) continue;
    const serverIndent = indentOf(model.lines[item.line - 1] || '');
    const raw = `${serverIndent}${rawWithoutComment(item)}`;
    const suffix = item.comment ? ` # ${item.comment}` : '';
    const flags = `check inter ${inter} fall ${fall} rise ${rise}${checkSsl && item.server.flags.has('ssl') ? ' check-ssl' : ''}`;
    edits.push({ type: 'replace', line: item.line, text: `${raw} ${flags}${suffix}` });
    added += 1;
  }

  const updated = ensureTrailingNewline(applyEdits(text, edits));
  if (updated === ensureTrailingNewline(text)) {
    return { text, summary: '', errors: ['The requested health-check settings are already present.'] };
  }

  const stamped = options.stamp === false
    ? updated
    : stampWorkbenchChange(
      updated,
      `Configured HTTP health check for ${backend.name}: ${method} ${uri} -> ${status}`,
    );

  return {
    text: stamped,
    summary: `Configured ${method} ${uri} -> ${status}${host ? ` with Host: ${host}` : ''} and ${added > 0 ? `enabled checks on ${added} server${added === 1 ? '' : 's'}` : 'kept the existing server checks'} in ${backend.name}.`,
    added,
  };
}

function frontendsMissingForwardfor(model) {
  const defaults = model.defaults[0];
  const inheritedForward = defaults?.items.some((item) =>
    item.keyword === 'option' && item.value === 'forwardfor',
  );
  if (inheritedForward) return [];
  return model.frontends.filter((frontend) => {
    if (frontend.effectiveMode !== 'http' || frontend.binds.length === 0) return false;
    const hasForward = frontend.items.some((item) =>
      item.keyword === 'option' && item.value === 'forwardfor',
    );
    const manual = frontend.items.some((item) =>
      item.raw.includes('X-Forwarded-For') || item.raw.includes('X-Client-IP'),
    );
    return !hasForward && !manual;
  });
}

export function applyForwardfor(text, model) {
  const frontends = frontendsMissingForwardfor(model);
  if (frontends.length === 0) return { text, summary: 'Client-IP forwarding already configured.' };
  const edits = frontends.map((frontend) => ({
    type: 'insert',
    line: routeInsertionLine(frontend),
    lines: ['\toption forwardfor'],
  }));
  return {
    text: ensureTrailingNewline(applyEdits(text, edits)),
    summary: `Added option forwardfor to ${frontends.length} HTTP frontend${frontends.length === 1 ? '' : 's'}.`,
  };
}

export function applySecurityHeaders(text, model) {
  const frontends = frontendsMissingSecurityHeaders(model);
  if (frontends.length === 0) return { text, summary: 'Browser security response headers already present.' };
  const edits = [];
  let added = 0;

  for (const frontend of frontends) {
    const missing = missingSecurityHeaders(frontend);
    if (missing.length === 0) continue;
    const firstItem = frontend.items[0];
    const indent = firstItem ? indentOf(model.lines[firstItem.line - 1] || '') : '\t';
    const hasPlainBind = frontend.binds.some((bind) => !bind.ssl);
    const lines = missing.map((header) => {
      const condition = header.name === HSTS_HEADER.name && hasPlainBind ? ' if { ssl_fc }' : '';
      return `${indent}http-response set-header ${header.name} ${header.value}${condition}`;
    });
    edits.push({ type: 'insert', line: routeInsertionLine(frontend), lines });
    added += lines.length;
  }

  return {
    text: ensureTrailingNewline(applyEdits(text, edits)),
    summary: `Added ${added} browser security response header${added === 1 ? '' : 's'} to ${frontends.length} HTTP frontend${frontends.length === 1 ? '' : 's'}.`,
  };
}

export function applyStatsTimeout(text, model) {
  const global = globalSection(model);
  const socket = global?.items.find((item) => item.keyword === 'stats' && item.args[0] === 'socket');
  if (!socket) return { text, summary: 'No runtime socket to update.' };
  if (global.items.some((item) => item.keyword === 'stats' && item.args[0] === 'timeout')) {
    return { text, summary: 'Stats timeout already present.' };
  }
  const line = `${indentOf(socket.raw)}stats timeout 30s`;
  return {
    text: ensureTrailingNewline(applyEdits(text, [{ type: 'insert', line: socket.line + 1, lines: [line] }])),
    summary: 'Added stats timeout 30s to the Runtime API socket configuration.',
  };
}

export function applyStatsSocketMode(text, model) {
  const global = globalSection(model);
  const socket = global?.items.find((item) => item.keyword === 'stats' && item.args[0] === 'socket');
  if (!socket) return { text, summary: 'No runtime socket to update.' };
  const args = [...socket.args];
  const modeIndex = args.indexOf('mode');
  if (modeIndex >= 0) {
    if (args[modeIndex + 1] === '660') return { text, summary: 'Runtime socket already uses mode 660.' };
    args[modeIndex + 1] = '660';
  } else {
    const levelIndex = args.indexOf('level');
    args.splice(levelIndex >= 0 ? levelIndex : args.length, 0, 'mode', '660');
  }
  const line = `${indentOf(socket.raw)}stats ${args.join(' ')}`;
  return {
    text: ensureTrailingNewline(applyEdits(text, [{ type: 'replace', line: socket.line, text: line }])),
    summary: 'Set the Runtime API socket to mode 660 so only the owner/group can use it.',
  };
}

export const BEST_PRACTICE_FIXES = [
  {
    id: 'tls-baseline',
    title: 'Set a modern TLS baseline',
    summary: 'Require TLS 1.2+, disable TLS session tickets and remove weaker legacy minimums.',
    detail:
      'TLS 1.0/1.1 are deprecated. Session tickets with static keys weaken forward secrecy. This fix updates the global bind defaults only; per-bind options can still override them, so review the diff.',
    risk: 'Low. Old clients that cannot negotiate TLS 1.2 will be rejected. Test before applying to public endpoints.',
    impact: 'TLS',
    requiresAcknowledgement: true,
    applies: (model) => sslBinds(model).length > 0 && !effectiveTlsBaseline(model),
    apply: applyTlsBaseline,
  },
  {
    id: 'timeouts',
    title: 'Add explicit core timeouts',
    summary: 'Add missing connect, client, server, HTTP request-header and keep-alive timeouts to defaults.',
    detail:
      'This fix only fills gaps. It never overwrites an existing timeout. Values are deliberately conservative starting points: connect 5s, client/server 30s, http-request 10s, http-keep-alive 30s.',
    risk: 'Low–medium. A 30s server timeout may be too short for long-running generation or streaming endpoints. Review the values before applying.',
    impact: 'Reliability',
    requiresAcknowledgement: true,
    applies: (model) => {
      const defaults = model.defaults[0];
      if (!defaults) return false;
      return ['connect', 'client', 'server'].some((name) => !effectiveTimeout(model, defaults, name))
        || (model.sections.some((section) => ['frontend', 'backend', 'listen'].includes(section.type) && section.effectiveMode === 'http')
          && (!effectiveTimeout(model, defaults, 'http-request') || !effectiveTimeout(model, defaults, 'http-keep-alive')));
    },
    apply: applyTimeouts,
  },
  {
    id: 'server-checks',
    title: 'Enable health checks where the check is safe',
    summary: 'Add `check inter 5s fall 3 rise 3` to server lines that lack active checks, except backends with a bare `option httpchk`.',
    detail:
      'This is a TCP connect check unless the backend already configures `option httpchk` or `option tcp-check`; in that case the added `check` activates the configured method. Backends with a bare `option httpchk` are skipped because HAProxy sends `OPTIONS / HTTP/1.0` by default, and a 401/404/405 response would mark a healthy server DOWN. Configure an explicit request such as `option httpchk GET /health` plus `http-check expect status 200` first. Health checks remove dead servers from rotation before users see errors.',
    risk: 'Medium. A false positive on a single-server backend is a full outage. Services that reject short-lived connections may be marked down. Test the exact check against every application before applying.',
    impact: 'Availability',
    requiresAcknowledgement: true,
    applies: (model) => model.backends.some((backend) =>
      !isBareHttpCheck(model, backend) &&
      backend.items.some((item) => item.keyword === 'server' && item.server && !effectiveServerCheck(backend, item.server, model.defaults[0])),
    ),
    apply: applyServerChecks,
  },
  {
    id: 'forwardfor',
    title: 'Forward the client IP',
    summary: 'Add `option forwardfor` to HTTP frontends that do not already forward a client address.',
    detail:
      'Applications behind HAProxy otherwise see the proxy address as the client. This fix adds the standard X-Forwarded-For header only where no manual forwarding was detected.',
    risk: 'Low–medium. The backend must trust X-Forwarded-For only from HAProxy; otherwise clients can spoof it. Do not enable this on a frontend that already receives untrusted X-Forwarded-For headers from another proxy.',
    impact: 'Observability',
    requiresAcknowledgement: true,
    applies: (model) => frontendsMissingForwardfor(model).length > 0,
    apply: applyForwardfor,
  },
  {
    id: 'security-headers',
    title: 'Add browser security response headers',
    summary: 'Set MIME-sniffing, clickjacking, referrer and browser-feature protections, plus HSTS on TLS frontends.',
    detail:
      'Adds only headers missing from each HTTP frontend: X-Content-Type-Options nosniff, X-Frame-Options DENY, Referrer-Policy strict-origin-when-cross-origin, Permissions-Policy and, on TLS frontends, Strict-Transport-Security max-age=31536000. HSTS is conditional on ssl_fc for listeners that also accept plaintext. This fix deliberately does not add Content-Security-Policy, which is application-specific. `set-header` replaces an application-provided header; coordinate or remove duplicate application values.',
    risk: 'Medium. X-Frame-Options DENY breaks legitimate iframes, a one-year HSTS policy is a browser commitment and can break HTTP-only hosts or subdomains, and `set-header` can override application headers. Review framing, HTTPS-only status, subdomains and all client behavior before applying. HSTS does not include subdomains in this baseline.',
    impact: 'Security',
    requiresAcknowledgement: true,
    applies: (model) => frontendsMissingSecurityHeaders(model).length > 0,
    apply: applySecurityHeaders,
  },
  {
    id: 'stats-timeout',
    title: 'Bound the Runtime API socket timeout',
    summary: 'Add `stats timeout 30s` beside a configured stats socket.',
    detail:
      'A runtime client that connects and stalls can hold resources. A bounded timeout keeps the Runtime API responsive without changing traffic routing.',
    risk: 'Low. Long-running interactive Runtime API sessions may need a higher timeout or reconnects.',
    impact: 'Operations',
    applies: (model) => {
      const global = globalSection(model);
      return Boolean(global?.items.some((item) => item.keyword === 'stats' && item.args[0] === 'socket')) &&
        !global.items.some((item) => item.keyword === 'stats' && item.args[0] === 'timeout');
    },
    apply: applyStatsTimeout,
  },
  {
    id: 'stats-socket-permissions',
    title: 'Restrict the Runtime API socket',
    summary: 'Set the admin stats socket to mode 660.',
    detail:
      'The admin socket can change server state and weights. Ensure only the HAProxy owner/group can access it.',
    risk: 'Low–medium. A monitoring process that previously relied on broader socket permissions may need to join the HAProxy group.',
    impact: 'Security',
    requiresAcknowledgement: true,
    applies: (model) => {
      const global = globalSection(model);
      const socket = global?.items.find((item) => item.keyword === 'stats' && item.args[0] === 'socket');
      if (!socket) return false;
      const modeIndex = socket.args.indexOf('mode');
      const mode = modeIndex >= 0 ? socket.args[modeIndex + 1] : null;
      if (!mode) return socket.args.includes('level') && socket.args[socket.args.indexOf('level') + 1] === 'admin';
      return /^[0-7]{3,4}$/.test(mode) && (Number.parseInt(mode, 8) & 0o007) !== 0;
    },
    apply: applyStatsSocketMode,
  },
];

/** Map analyzer finding ids to the safe best-practice fixes that can remediate them. */
const FINDING_FIX_MAP = [
  { pattern: /^health-(checks-not-enabled|no-check|mixed-checks)/, ids: ['server-checks'] },
  {
    pattern: /^timeouts-(default-(connect|client|server)|frontend-client|backend-(server|connect)|http-request|http-keepalive)/,
    ids: ['timeouts'],
  },
  { pattern: /^tls-(old-min-version|min-version-missing|tickets-enabled)/, ids: ['tls-baseline'] },
  { pattern: /^routing-no-forwardfor/, ids: ['forwardfor'] },
  { pattern: /^security-headers-missing/, ids: ['security-headers'] },
  { pattern: /^operations-stats-timeout/, ids: ['stats-timeout'] },
  { pattern: /^security-stats-socket-(mode|world)/, ids: ['stats-socket-permissions'] },
];

export function fixIdsForFinding(finding) {
  if (!finding?.id) return [];
  return FINDING_FIX_MAP
    .filter((entry) => entry.pattern.test(finding.id))
    .flatMap((entry) => entry.ids);
}

export function canFixFinding(model, finding) {
  if (finding?.id?.startsWith('health-bare-httpchk-')) return false;
  return fixIdsForFinding(finding).some((id) => {
    const fix = BEST_PRACTICE_FIXES.find((entry) => entry.id === id);
    if (!fix || !fix.applies(model)) return false;
    if (id === 'server-checks' && finding?.backend) {
      const backend = model.backends.find((entry) => entry.name === finding.backend);
      if (!backend || isBareHttpCheck(model, backend)) return false;
    }
    return true;
  });
}

export function applyFindingFix(text, finding) {
  return applyBestPracticeFixes(text, fixIdsForFinding(finding), {
    action: finding?.title ? `Fixed warning: ${finding.title}` : 'Fixed analyzer finding',
  });
}

export function applyBestPracticeFixes(text, ids, options = {}) {
  let current = text;
  const applied = [];
  let model = parseConfig(current);
  for (const id of ids) {
    const fix = BEST_PRACTICE_FIXES.find((entry) => entry.id === id);
    if (!fix || !fix.applies(model)) continue;
    const result = fix.apply(current, model);
    if (!result || result.text === current) continue;
    current = result.text;
    applied.push({ id, title: fix.title, summary: result.summary });
    model = parseConfig(current);
  }
  if (applied.length > 0) {
    current = stampWorkbenchChange(
      current,
      options.action || `Applied ${applied.map((item) => item.title).join(', ')}`,
    );
  }
  return { text: current, applied };
}

export function buildBestPracticeChecklist(model, analysis) {
  const ssl = sslBinds(model);
  const defaults = model.defaults[0];
  const finding = (idPrefix) => analysis.findings.some((entry) => entry.id.startsWith(idPrefix));
  const http = model.frontends.filter((frontend) => frontend.effectiveMode === 'http' && frontend.binds.length > 0);
  const servers = model.backends.flatMap((backend) => backend.servers.map((server) => ({ backend, server })));
  const allChecked = servers.length === 0 || servers.every(({ backend, server }) => effectiveServerCheck(backend, server, defaults));
  const bareHttpCheck = model.backends.some((backend) =>
    backend.servers.length > 0 && isBareHttpCheck(model, backend),
  );
  const statsSocket = model.global?.items.find((item) => item.keyword === 'stats' && item.args[0] === 'socket');
  const hasLog = Boolean(model.global?.items.some((item) => item.keyword === 'log')) ||
    Boolean(defaults?.items.some((item) => item.keyword === 'log'));
  const hasMaxconn = model.sections.some((section) => section.items.some((item) => item.keyword === 'maxconn'));
  const tlsMin = () => {
    const { args } = bindOptions(model);
    const minIndex = args.indexOf('ssl-min-ver');
    const min = minIndex >= 0 ? args[minIndex + 1] : null;
    return min || (args.includes('no-tlsv10') && args.includes('no-tlsv11') ? 'TLSv1.2 (implied)' : null);
  };
  const min = tlsMin();
  const plainHttp = http.filter((frontend) => frontend.binds.some((bind) => !bind.ssl && (bind.port === '80' || bind.port === null)));
  const httpRedirect = plainHttp.some((frontend) =>
    frontend.items.some((item) => item.keyword === 'http-request' && item.action === 'redirect'),
  );
  const duplicates = analysis.findings.some((entry) => entry.title.toLowerCase().includes('duplicate'));
  const versionIssues = analysis.findings.filter((entry) => entry.category === 'version');
  const httpReuseNever = Boolean(defaults?.items.some((item) =>
    item.keyword === 'http-reuse' && item.args[0] === 'never',
  )) || model.backends.some((backend) =>
    backend.items.some((item) => item.keyword === 'http-reuse' && item.args[0] === 'never'),
  );
  const unverifiedCertHeaders = finding('security-client-cert-unverified');
  const securityHeaderFrontends = frontendsMissingSecurityHeaders(model);
  const checkedBackends = model.backends.filter((backend) =>
    backend.servers.some((server) => effectiveServerCheck(backend, server, defaults)),
  );
  const missingCheckTimeout = checkedBackends.filter((backend) =>
    !effectiveTimeout(model, backend, 'check'),
  );
  const tlsServers = model.backends.flatMap((backend) =>
    backend.servers
      .filter((server) => effectiveServerSsl(backend, server, defaults))
      .map((server) => ({ backend, server })),
  );
  const unverifiedTlsServers = tlsServers.filter(({ backend, server }) => {
    const verify = effectiveServerVerify(backend, server, defaults);
    return !verify || verify === 'none' || verify === 'optional';
  });
  const multiServerBackends = model.backends.filter((backend) => backend.servers.length > 1);
  const defaultRedispatch = defaults?.items.some((item) =>
    item.keyword === 'option' && item.value === 'redispatch',
  );
  const backendRedispatch = (backend) => {
    const disabled = backend.items.some((item) =>
      item.keyword === 'no option' && item.value === 'redispatch',
    );
    if (disabled) return false;
    return Boolean(defaultRedispatch) || backend.items.some((item) =>
      item.keyword === 'option' && item.value === 'redispatch',
    );
  };
  const missingRedispatch = multiServerBackends.filter((backend) => !backendRedispatch(backend));
  const hardStopAfter = model.global?.items.find((item) => item.keyword === 'hard-stop-after');
  const check = (id, title, status, detail, action = null) => ({ id, title, status, detail, action });

  return [
    check(
      'structure',
      'Configuration structure is valid for analysis',
      analysis.counts.error === 0 ? 'pass' : 'fail',
      analysis.counts.error === 0
        ? 'No structural errors were found by the built-in analyzer. Always run `haproxy -c` with the real target binary before deploying.'
        : `${analysis.counts.error} structural error${analysis.counts.error === 1 ? '' : 's'} would likely prevent startup.`,
      analysis.counts.error > 0 ? { type: 'analyze', label: 'Review errors' } : null,
    ),
    check(
      'timeouts',
      'Explicit connection and request timeouts',
      !defaults || ['connect', 'client', 'server'].some((name) => !effectiveTimeout(model, defaults, name))
        ? 'fail'
        : !effectiveTimeout(model, defaults, 'http-request') && http.length > 0
          ? 'warn'
          : 'pass',
      !defaults
        ? 'No defaults section exists; timeouts fall back to built-ins.'
        : ['connect', 'client', 'server'].some((name) => !effectiveTimeout(model, defaults, name))
          ? 'One or more core timeouts are missing from defaults.'
          : !effectiveTimeout(model, defaults, 'http-request') && http.length > 0
            ? 'Core timeouts exist, but HTTP request-header timeout is missing.'
            : 'Connect, client and server timeouts are explicit.',
      { type: 'fix', id: 'timeouts', label: 'Add missing timeouts' },
    ),
    check(
      'tls',
      'TLS 1.2+ with safe defaults',
      ssl.length === 0 ? 'n/a' : min && STRONG_MIN.has(String(min).split(' ')[0]) ? 'pass' : 'fail',
      ssl.length === 0
        ? 'No TLS-terminating binds were found. This is only acceptable if TLS ends at a trusted layer in front of HAProxy.'
        : min && STRONG_MIN.has(String(min).split(' ')[0])
          ? `Minimum ${min} is configured${effectiveTlsBaseline(model) ? ', TLS tickets are disabled.' : '; review ticket settings.'}`
          : 'No effective TLS 1.2 minimum was found.',
      ssl.length && !(min && STRONG_MIN.has(String(min).split(' ')[0]) && effectiveTlsBaseline(model))
        ? { type: 'fix', id: 'tls-baseline', label: 'Apply TLS baseline' }
        : null,
    ),
    check(
      'cipher-list',
      'Explicit modern TLS 1.2 cipher list',
      ssl.length === 0 ? 'n/a' : finding('tls-weak-ciphers') ? 'fail' : finding('tls-ciphers-not-set') ? 'warn' : 'pass',
      ssl.length === 0
        ? 'No SSL bind to review.'
        : finding('tls-weak-ciphers')
          ? 'Legacy cipher tokens were detected.'
          : finding('tls-ciphers-not-set')
            ? 'The cipher list depends on the OpenSSL build rather than an explicit policy.'
            : 'An explicit cipher list without known weak tokens is present.',
    ),
    check(
      'health',
      'All servers have active health checks',
      servers.length === 0 ? 'n/a' : !allChecked ? 'fail' : bareHttpCheck ? 'warn' : 'pass',
      servers.length === 0
        ? 'No servers are defined.'
        : !allChecked
          ? `${servers.filter(({ backend, server }) => !effectiveServerCheck(backend, server, defaults)).length} server(s) have no check.`
          : bareHttpCheck
            ? 'Every server has a check, but at least one backend uses a bare `option httpchk`. That sends `OPTIONS /` and can mark a healthy server DOWN. Configure an explicit health endpoint.'
            : 'Every server has a check. Review timing and the check method (TCP vs HTTP health endpoint).',
      servers.length && !allChecked
        ? { type: 'fix', id: 'server-checks', label: 'Enable checks' }
        : bareHttpCheck
          ? { type: 'http-checks', label: 'Configure HTTP checks' }
          : null,
    ),
    check(
      'health-timeout',
      'Health checks have an explicit timeout',
      checkedBackends.length === 0 ? 'n/a' : missingCheckTimeout.length === 0 ? 'pass' : 'warn',
      checkedBackends.length === 0
        ? 'No backend uses active health checks.'
        : missingCheckTimeout.length === 0
          ? 'Every checked backend has an effective `timeout check`.'
          : `${missingCheckTimeout.length} checked backend${missingCheckTimeout.length === 1 ? '' : 's'} rely on the implicit check timeout: ${missingCheckTimeout.map((backend) => backend.name).join(', ')}. HAProxy falls back to the check interval, which can mark slow-but-healthy servers DOWN.`,
    ),
    check(
      'logging',
      'Logging and runtime observability',
      !hasLog ? 'fail' : !statsSocket ? 'warn' : 'pass',
      !hasLog
        ? 'No log target was found. Troubleshooting will be much harder.'
        : !statsSocket
          ? 'Logging is configured, but no runtime socket exists for live inspection and graceful state changes.'
          : 'A log target and runtime socket are configured.',
    ),
    check(
      'maxconn',
      'Connection limits are explicit',
      hasMaxconn ? 'pass' : 'warn',
      hasMaxconn
        ? 'A maxconn limit is present. Verify it against file-descriptor and memory limits.'
        : 'No maxconn was found; a spike can exhaust descriptors or memory.',
    ),
    check(
      'reload-drain',
      'Reload drain time is bounded',
      hardStopAfter ? 'pass' : 'warn',
      hardStopAfter
        ? '`hard-stop-after` is set. Confirm it is longer than the longest legitimate request or tunnel.'
        : 'No `hard-stop-after` was found. A graceful reload can leave an old worker draining indefinitely if a long-lived connection never finishes. Set a bound above the longest legitimate request/tunnel, or document why unlimited drain is acceptable.',
    ),
    check(
      'redispatch',
      'Failover retry semantics are deliberate',
      multiServerBackends.length === 0 ? 'n/a' : missingRedispatch.length === 0 ? 'pass' : 'warn',
      multiServerBackends.length === 0
        ? 'No multi-server backend was found.'
        : missingRedispatch.length === 0
          ? 'Multi-server backends enable `option redispatch` directly or through defaults.'
          : `${missingRedispatch.length} multi-server backend${missingRedispatch.length === 1 ? '' : 's'} do not enable \`option redispatch\`: ${missingRedispatch.map((backend) => backend.name).join(', ')}. A retry may stay on the same failed server. Confirm retry semantics, especially for non-idempotent requests.`,
    ),
    check(
      'stats-socket',
      'Runtime socket is protected',
      !statsSocket ? 'n/a' : finding('security-stats-socket') ? 'fail' : 'pass',
      !statsSocket
        ? 'No runtime socket; this check does not apply.'
        : finding('security-stats-socket')
          ? 'The admin socket permissions need attention.'
          : 'The stats socket is restricted or explicitly configured.',
    ),
    check(
      'forwardfor',
      'Client IP is forwarded to HTTP backends',
      http.length === 0 ? 'n/a' : finding('routing-no-forwardfor') ? 'warn' : 'pass',
      http.length === 0
        ? 'No HTTP frontends were found.'
        : finding('routing-no-forwardfor')
          ? 'One or more HTTP frontends do not forward the client address.'
          : 'Client address forwarding appears to be configured.',
      finding('routing-no-forwardfor') ? { type: 'fix', id: 'forwardfor', label: 'Add forwardfor' } : null,
    ),
    check(
      'http-redirect',
      'Public plaintext HTTP is redirected',
      plainHttp.length === 0 ? 'n/a' : httpRedirect ? 'pass' : 'warn',
      plainHttp.length === 0
        ? 'No plaintext HTTP listener was detected.'
        : httpRedirect
          ? 'An HTTPS redirect is configured.'
          : 'A plaintext HTTP listener has no detected HTTPS redirect. Confirm this is intentional.',
    ),
    check(
      'client-cert',
      'Client certificate identity is verified',
      unverifiedCertHeaders ? 'fail' : 'n/a',
      unverifiedCertHeaders
        ? 'Certificate fields are forwarded without `verify required`. Do not trust them as identity.'
        : 'No unverified client-certificate identity forwarding was detected.',
    ),
    check(
      'upstream-tls',
      'Upstream TLS certificates are verified',
      tlsServers.length === 0 ? 'n/a' : unverifiedTlsServers.length === 0 ? 'pass' : 'warn',
      tlsServers.length === 0
        ? 'No server line uses `ssl`.'
        : unverifiedTlsServers.length === 0
          ? 'Every TLS server uses `verify required` directly or through a `default-server` policy.'
          : `${unverifiedTlsServers.length} TLS server${unverifiedTlsServers.length === 1 ? '' : 's'} do not use \`verify required\`: ${unverifiedTlsServers.map(({ server }) => server.name).join(', ')}. Encryption without verification does not authenticate the upstream.`,
    ),
    check(
      'security-headers',
      'Browser security response headers',
      http.length === 0 ? 'n/a' : securityHeaderFrontends.length === 0 ? 'pass' : 'warn',
      http.length === 0
        ? 'No HTTP frontend with a bind was found.'
        : securityHeaderFrontends.length === 0
          ? 'Every HTTP frontend sets the baseline headers in HAProxy; TLS frontends also set HSTS. Confirm the application does not overwrite them.'
          : `${securityHeaderFrontends.length} HTTP frontend${securityHeaderFrontends.length === 1 ? '' : 's'} do not set the baseline in HAProxy: ${securityHeaderFrontends.map((frontend) => frontend.name).join(', ')}. The application layer may already set them; that is not visible in this config. HSTS is only expected on TLS frontends.`,
      securityHeaderFrontends.length > 0 ? { type: 'fix', id: 'security-headers', label: 'Add headers' } : null,
    ),
    check(
      'version',
      'No known 3.x blockers',
      versionIssues.some((entry) => entry.severity === 'error') ? 'fail' : versionIssues.length ? 'warn' : 'pass',
      versionIssues.length
        ? `${versionIssues.length} version-related finding(s) need review before upgrading.`
        : 'No known removed or deprecated syntax was detected for the 3.x target.',
      versionIssues.length ? { type: 'versions', label: 'Upgrade guide' } : null,
    ),
    check(
      'duplicates',
      'No duplicate proxy or server names',
      duplicates ? 'warn' : 'pass',
      duplicates
        ? 'Duplicate names are rejected by HAProxy 3.3+ and can route traffic to the wrong object today.'
        : 'No duplicate proxy or server names were detected.',
    ),
    check(
      'balance',
      'Explicit balance algorithm on multi-server backends',
      finding('version-implicit-balance-default') ? 'warn' : 'pass',
      finding('version-implicit-balance-default')
        ? 'One or more multi-server backends rely on the implicit default. HAProxy 3.3 changed it from roundrobin to random.'
        : 'Multi-server backends either set an explicit balance algorithm or have only one server.',
    ),
    check(
      'reuse',
      'Backend connection reuse is not disabled',
      httpReuseNever ? 'warn' : 'pass',
      httpReuseNever
        ? '`http-reuse never` forces a new upstream connection per request. Confirm it is required.'
        : 'No global `http-reuse never` policy was detected on HTTP backends.',
    ),
  ];
}
