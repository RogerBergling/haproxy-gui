import {
  AiHttpError,
  askAi,
  getAiModels,
  getAiStatus,
  getAiVersions,
  loginAi,
  logoutAi,
  validateAi,
  verifyAi,
} from '../ai.js';
import { getCurrent } from '../storage.js';
import { esc, icon, toast } from '../ui.js';

function docsLink() {
  return '<a href="https://github.com/RogerBergling/haproxy-gui/blob/main/docs/AI_ASSIST.md" target="_blank" rel="noopener noreferrer">AI setup guide</a>';
}

function pageHead(status = {}) {
  const versions = status.versions || [];
  return `<header class="page-head">
    <div class="page-head-copy">
      <span class="eyebrow">Optional AI assist</span>
      <h1>Ask, verify and validate this HAProxy config</h1>
      <p class="page-lede">The AI companion answers questions and reviews the configuration alongside the deterministic analyzer and a real <code>haproxy -c</code> run. It never applies changes and can be wrong.</p>
      <div class="meta-strip">
        <span class="pill">${icon('shield')}OneGate 2FA + local AI gate</span>
        <span class="pill">${icon('code')}OpenCode GO</span>
        <span class="pill ${versions.length ? 'ok' : 'warn'}">${versions.length} validator version${versions.length === 1 ? '' : 's'}</span>
      </div>
    </div>
    <div class="page-actions"><a class="btn btn-ghost" href="#/security">${icon('shield')}Data boundary</a></div>
  </header>`;
}

function disabledHTML(status) {
  return `${pageHead(status)}
    <section class="empty-state">
      <div class="empty-icon">${icon('lock')}</div>
      <h2>AI assist is not enabled</h2>
      <p>${esc(status?.reason || 'This deployment has not enabled the optional AI companion, or OneGate did not authorize this request.')}</p>
      <p class="muted-note">The normal Workbench, analyzer, topology, simulator and history remain fully available without AI.</p>
      <div class="empty-actions">${docsLink()}<a class="btn btn-ghost" href="#/analyze">Open deterministic analysis</a></div>
    </section>`;
}

function loginHTML(status) {
  return `${pageHead(status)}
    <div class="ai-login-grid">
      <section class="ai-card">
        <span class="eyebrow">Second gate</span>
        <h2>Unlock the local AI account</h2>
        <p>OneGate has already enforced app-wide 2FA and sent the required secret. This local account protects AI inference only. It is not a Workbench-wide login.</p>
        <form data-ai-login-form class="form-grid" autocomplete="off">
          <label class="field"><span>AI username</span><input name="username" value="admin" autocomplete="username"></label>
          <label class="field"><span>AI password</span><input name="password" type="password" autocomplete="current-password" required></label>
          <div class="ai-actions span-2"><button class="btn btn-primary" type="submit">${icon('lock')}Unlock AI</button></div>
        </form>
        <div class="callout warn" data-ai-login-error hidden></div>
      </section>
      <aside class="ai-card ai-side-copy">
        <h3>What this means</h3>
        <ul class="check-list">
          <li>${icon('check')}<span>No OpenCode key ever reaches the browser.</span></li>
          <li>${icon('check')}<span>The local password is stored only as a scrypt hash on the server.</span></li>
          <li>${icon('warning')}<span>AI requests send the selected configuration to OpenCode Cloud after explicit consent.</span></li>
          <li>${icon('lock')}<span>Private key blocks are rejected before any request leaves the server.</span></li>
        </ul>
      </aside>
    </div>`;
}

function optionList(items, selected, label) {
  return items.map((item) => {
    const value = typeof item === 'string' ? item : item.id;
    const name = typeof item === 'string' ? item : `${item.name || item.id}${item.provider ? ` · ${item.provider}` : ''}`;
    return `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(name)}${label ? ` ${esc(label(value))}` : ''}</option>`;
  }).join('');
}

export function codeHTML(text) {
  return String(text || '').split('\n').map((line, index) => {
    const number = index + 1;
    return `<div class="ai-code-line" id="ai-line-${number}" data-line="${number}"><span class="ai-code-number">${number}</span><span class="ai-code-text">${esc(line) || ' '}</span></div>`;
  }).join('');
}

function lineButton(label, line) {
  return `<button type="button" class="line-link" data-ai-line="${line}">${label}</button>`;
}

export function linkLineReferences(text) {
  return esc(text)
    .replace(/\b(line)\s+(\d{1,6})\b/gi, (_, label, line) => lineButton(`${label} ${line}`, line))
    .replace(/\b(haproxy\.cfg|config)\s*:\s*(\d{1,6})\b/gi, (_, label, line) => lineButton(`${label}:${line}`, line));
}

export function referencedLineNumbers(...texts) {
  const lines = new Set();
  for (const text of texts) {
    for (const match of String(text || '').matchAll(/\bline\s+(\d{1,6})\b/gi)) lines.add(Number(match[1]));
    for (const match of String(text || '').matchAll(/\b(?:haproxy\.cfg|config)\s*:\s*(\d{1,6})\b/gi)) lines.add(Number(match[1]));
  }
  return lines;
}

function markReferencedLines(container, lines) {
  if (!container) return;
  container.querySelectorAll('.ai-code-line').forEach((row) => {
    row.classList.toggle('is-referenced', lines.has(Number(row.dataset.line)));
  });
}

function jumpToLine(container, line) {
  if (!container || !Number.isInteger(line) || line < 1) return;
  const target = container.querySelector(`[data-line="${line}"]`);
  if (!target) return;
  container.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const codeRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const top = container.scrollTop + targetRect.top - codeRect.top - container.clientHeight / 2 + targetRect.height / 2;
  container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  container.querySelectorAll('.ai-code-line.is-active').forEach((row) => row.classList.remove('is-active'));
  target.classList.add('is-active');
}

function findingsHTML(analysis) {
  if (!analysis) return '';
  const findings = (analysis.findings || []).slice(0, 80);
  return `<section class="ai-result-card">
    <div class="section-head small"><div><span class="eyebrow">Deterministic</span><h3>Analyzer result</h3></div><p>Score ${esc(analysis.score)} · ${esc(analysis.grade)} · ${esc(analysis.counts?.error || 0)} errors · ${esc(analysis.counts?.warning || 0)} warnings · ${esc(analysis.counts?.recommendation || 0)} recommendations</p></div>
    ${findings.length ? `<div class="ai-findings">${findings.map((finding) => `<article class="ai-finding severity-${esc(finding.severity)}">
      <div><span class="pill tiny ${finding.severity === 'error' ? 'danger' : finding.severity === 'warning' ? 'warn' : 'neutral'}">${esc(finding.severity)}</span>${finding.line ? `<button type="button" class="line-link" data-ai-line="${esc(finding.line)}">line ${esc(finding.line)}</button>` : ''}</div>
      <strong>${esc(finding.title)}</strong>
      <p>${esc(finding.detail)}</p>
      ${finding.fix ? `<p class="ai-fix"><strong>Fix:</strong> ${esc(finding.fix)}</p>` : ''}
    </article>`).join('')}</div>` : '<p class="muted-note">No deterministic findings.</p>'}
        ${analysis.findingsTruncated ? '<p class="muted-note">Finding list truncated for the prompt and UI.</p>' : ''}
  </section>`;
}

function validationHTML(validation) {
  if (!validation) return '';
  const ok = validation.ok === true || validation.exitCode === 0;
  const stubbed = Array.isArray(validation.stubbedFiles) ? validation.stubbedFiles : [];
  const verdict = ok
    ? stubbed.length
      ? 'HAProxy accepted the configuration syntax with stubbed external files.'
      : 'HAProxy accepted the configuration syntax.'
    : validation.timedOut
      ? 'Validation timed out.'
      : 'HAProxy rejected the configuration.';
  return `<section class="ai-result-card">
    <div class="section-head small"><div><span class="eyebrow">Real binary</span><h3>haproxy -c result</h3></div><p>HAProxy ${esc(validation.version)} · exit ${esc(validation.exitCode)} · ${esc(validation.durationMs || 0)}ms</p></div>
    <div class="callout ${ok ? 'info' : 'danger'}">${icon(ok ? 'check' : 'warning')}<p><strong>${verdict}</strong> ${stubbed.length ? 'Missing external files were replaced with sandbox stubs for the syntax check. Their contents were not validated.' : 'Certificate paths and other files are checked inside the validator sandbox.'}</p></div>
    ${stubbed.length ? `<div class="callout warn">${icon('warning')}<p><strong>Stubbed files:</strong></p><ul>${stubbed.map((item) => `<li><code>${esc(item)}</code></li>`).join('')}</ul></div>` : ''}
    ${validation.stdout ? `<pre class="ai-terminal">${linkLineReferences(validation.stdout)}</pre>` : ''}
    ${validation.stderr ? `<pre class="ai-terminal danger-text">${linkLineReferences(validation.stderr)}</pre>` : ''}
  </section>`;
}

function resultHTML(result, kind) {
  return `<div class="ai-result">
    ${result.answer ? `<section class="ai-result-card"><div class="section-head small"><div><span class="eyebrow">OpenCode GO</span><h3>AI review</h3></div><p>${esc(result.model || '')}${result.redactions ? ` · ${esc(result.redactions)} redaction${result.redactions === 1 ? '' : 's'}` : ''}</p></div><pre class="ai-answer"></pre></section>` : ''}
    ${validationHTML(result.validation)}
    ${findingsHTML(result.analysis)}
    <div class="callout warn">${icon('warning')}<p><strong>AI can be wrong.</strong> The deterministic analyzer and the selected HAProxy binary remain authoritative. Review every diff, test in staging and run <code>haproxy -c -f</code> against the exact production binary. Nothing is applied automatically.</p></div>
  </div>`;
}

function fillAnswer(container, answer) {
  const pre = container.querySelector('.ai-answer');
  if (pre) pre.innerHTML = linkLineReferences(answer || '(No AI answer returned.)');
}

export async function renderAi(view) {
  let status;
  try {
    status = await getAiStatus({ force: true });
  } catch (error) {
    const reason = error instanceof AiHttpError && [403, 404].includes(error.status)
      ? 'AI assist is hidden because OneGate did not authorize this request.'
      : error.message;
    view.innerHTML = disabledHTML({ enabled: false, reason, versions: [] });
    return null;
  }

  if (!status?.enabled) {
    view.innerHTML = disabledHTML(status || {});
    return null;
  }

  if (!status.authenticated) {
    view.innerHTML = loginHTML(status);
    const form = view.querySelector('[data-ai-login-form]');
    const errorBox = view.querySelector('[data-ai-login-error]');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        await loginAi(
          form.elements.username.value.trim(),
          form.elements.password.value,
          status.csrf,
        );
        toast('Local AI account unlocked.', { tone: 'ok' });
        await renderAi(view);
      } catch (error) {
        errorBox.hidden = false;
        errorBox.innerHTML = `${icon('warning')}<p>${esc(error.message)}</p>`;
        button.disabled = false;
      }
    });
    return null;
  }

  const current = getCurrent();
  if (!current) {
    view.innerHTML = `${pageHead(status)}
      <section class="empty-state">
        <div class="empty-icon">${icon('code')}</div>
        <h2>Import a configuration first</h2>
        <p>The AI companion reviews the saved browser-local configuration. Import or create one, then return here.</p>
        <div class="empty-actions"><a class="btn btn-primary" href="#/workbench">Open Workbench</a><a class="btn btn-ghost" href="#/">Home</a></div>
      </section>`;
    return null;
  }

  let modelsData;
  let versionsData;
  try {
    [modelsData, versionsData] = await Promise.all([getAiModels(), getAiVersions()]);
  } catch (error) {
    view.innerHTML = `${pageHead(status)}
      <section class="empty-state"><div class="empty-icon error">${icon('warning')}</div><h2>AI companion is not ready</h2><p>${esc(error.message)}</p><div class="empty-actions"><button class="btn btn-ghost" type="button" data-action="logout-ai">Log out</button>${docsLink()}</div></section>`;
    view.querySelector('[data-action="logout-ai"]')?.addEventListener('click', async () => {
      try { await logoutAi(status.csrf); } catch { /* best effort */ }
      await renderAi(view);
    });
    return null;
  }

  const models = modelsData.models || [];
  const versions = versionsData.versions || [];
  if (models.length === 0) {
    view.innerHTML = `${pageHead(status)}<section class="empty-state"><div class="empty-icon error">${icon('warning')}</div><h2>No chat models available</h2><p>The OpenCode service account did not return any supported chat models.</p></section>`;
    return null;
  }

  const defaultModel = models.find((model) => model.id === modelsData.defaultModel)?.id || models[0].id;
  const defaultVersion = versions.includes('3.2') ? '3.2' : versions[0] || '';
  const lineCount = current.text.split('\n').length;

  view.innerHTML = `${pageHead(status)}
    <div class="callout warn">${icon('warning')}<div><strong>AI mode is a data boundary.</strong><p>Ask and Verify send the current full configuration to the configured OpenCode GO service after your consent. Private key blocks are rejected. Treat AI output as a hypothesis, not validation.</p></div></div>
    <div class="ai-layout">
      <div class="ai-main">
        <section class="ai-card">
          <div class="section-head small"><div><span class="eyebrow">Request</span><h2>Ask or verify</h2></div><p>${esc(current.filename || 'haproxy.cfg')} · ${lineCount} lines · saved ${esc(current.label || 'current configuration')}</p></div>
          <div class="form-grid">
            <label class="field"><span>Model</span><select name="aiModel">${optionList(models, defaultModel)}</select><small>Model list comes from the OpenCode Console.</small></label>
            <label class="field"><span>HAProxy version for validation</span><select name="aiVersion" ${versions.length ? '' : 'disabled'}>${versions.length ? optionList(versions, defaultVersion) : '<option value="">No validator configured</option>'}</select><small>${versions.length ? 'The selected binary runs in a private sandbox.' : 'The AI review still works, but haproxy -c validation is unavailable.'}</small></label>
            <label class="field span-2"><span>Question <small>(optional for Verify)</small></span><textarea name="aiQuestion" rows="3" placeholder="Explain the TLS architecture. What would break if I enabled HSTS? Check the new ACL for security problems."></textarea></label>
            <label class="checkbox-field span-2"><input type="checkbox" name="aiConsent"><span>I understand the full configuration, with detected secret values redacted, will be sent to OpenCode GO for this request.</span></label>
          </div>
          <div class="ai-actions">
            <button class="btn btn-primary" type="button" data-ai-action="ask">${icon('search')}Ask AI</button>
            <button class="btn btn-primary" type="button" data-ai-action="verify">${icon('shield')}Verify config</button>
            <button class="btn btn-ghost" type="button" data-ai-action="validate" ${versions.length ? '' : 'disabled'}>${icon('code')}Validate with HAProxy</button>
            <button class="btn btn-ghost" type="button" data-action="logout-ai">${icon('lock')}Log out</button>
          </div>
          <div class="ai-progress" data-ai-progress hidden><span class="spinner"></span><span data-ai-progress-text>Working…</span></div>
          <div class="callout danger" data-ai-error hidden></div>
          <details class="ai-config-preview">
            <summary>What is sent to OpenCode</summary>
            <ul class="check-list">
              <li>${icon('check')}<span>Full configuration text.</span></li>
              <li>${icon('check')}<span>Server-side parser and analyzer results.</span></li>
              <li>${icon('check')}<span>Selected HAProxy validator output for Verify.</span></li>
              <li>${icon('warning')}<span>Private key blocks are rejected; passwords, bearer tokens and obvious secrets are redacted before the provider request.</span></li>
            </ul>
            <p class="muted-note">Consent is per request. Nothing runs on page load. Answers and prompts are not stored by the companion.</p>
          </details>
        </section>
        <section data-ai-result class="ai-result-host" hidden></section>
      </div>
      <aside class="ai-card ai-config-panel" aria-label="Current configuration">
        <div class="ai-config-head">
          <div><span class="eyebrow">Current config</span><h2>${esc(current.filename || 'haproxy.cfg')}</h2></div>
          <div class="ai-config-badges"><span class="pill tiny">${lineCount} lines</span><span class="pill tiny warn" data-ai-referenced hidden></span></div>
        </div>
        <div class="ai-config-tools">
          <label class="ai-line-jump"><span>Go to line</span><input type="number" min="1" max="${lineCount}" inputmode="numeric" data-ai-line-input></label>
          <button class="btn btn-ghost" type="button" data-ai-line-go>Go</button>
        </div>
        <div class="ai-code" data-ai-code tabindex="0">${codeHTML(current.text)}</div>
      </aside>
    </div>`;

  const form = view.querySelector('.ai-card');
  const modelSelect = form.querySelector('[name="aiModel"]');
  const versionSelect = form.querySelector('[name="aiVersion"]');
  const question = form.querySelector('[name="aiQuestion"]');
  const consent = form.querySelector('[name="aiConsent"]');
  const progress = view.querySelector('[data-ai-progress]');
  const progressText = view.querySelector('[data-ai-progress-text]');
  const errorBox = view.querySelector('[data-ai-error]');
  const resultHost = view.querySelector('[data-ai-result]');
  const codePanel = view.querySelector('[data-ai-code]');
  const lineInput = view.querySelector('[data-ai-line-input]');
  const lineGo = view.querySelector('[data-ai-line-go]');
  const referencedPill = view.querySelector('[data-ai-referenced]');
  const buttons = [...form.querySelectorAll('[data-ai-action], [data-action="logout-ai"]')];

  const jumpFromInput = () => jumpToLine(codePanel, Number.parseInt(lineInput?.value || '', 10));
  lineGo?.addEventListener('click', jumpFromInput);
  lineInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      jumpFromInput();
    }
  });
  resultHost.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-ai-line]');
    if (!trigger) return;
    event.preventDefault();
    jumpToLine(codePanel, Number.parseInt(trigger.dataset.aiLine, 10));
  });

  const setBusy = (busy, text = 'Working…') => {
    progress.hidden = !busy;
    progressText.textContent = text;
    buttons.forEach((button) => { button.disabled = busy; });
    if (!busy) {
      const ask = form.querySelector('[data-ai-action="ask"]');
      const verify = form.querySelector('[data-ai-action="verify"]');
      const validate = form.querySelector('[data-ai-action="validate"]');
      if (ask) ask.disabled = !consent.checked;
      if (verify) verify.disabled = !consent.checked;
      if (validate) validate.disabled = versions.length === 0;
    }
  };

  const showError = (message) => {
    errorBox.hidden = false;
    errorBox.innerHTML = `${icon('warning')}<p>${esc(message)}</p>`;
  };

  const run = async (kind) => {
    errorBox.hidden = true;
    const version = versionSelect?.value || '';
    if (!consent.checked && kind !== 'validate') {
      showError('Explicit consent is required before sending the configuration to OpenCode GO.');
      return;
    }
    if (kind === 'ask' && !question.value.trim()) {
      showError('Enter a question first, or use Verify config.');
      return;
    }
    if ((kind === 'verify' || kind === 'validate') && !version) {
      showError('Choose an HAProxy version, or configure validators for this deployment.');
      return;
    }

    setBusy(true, kind === 'validate' ? `Running HAProxy ${version} -c…` : 'Asking OpenCode GO…');
    try {
      const payload = {
        model: modelSelect.value,
        version,
        question: question.value.trim(),
        config: current.text,
        csrf: status.csrf,
      };
      const result = kind === 'ask'
        ? await askAi(payload)
        : kind === 'verify'
          ? await verifyAi(payload)
          : await validateAi({ version, config: current.text, csrf: status.csrf });
      resultHost.hidden = false;
      resultHost.innerHTML = kind === 'validate'
        ? `${validationHTML(result.validation)}<div class="callout info">${icon('info')}<p>Validation checked syntax with HAProxy ${esc(version)} in the private validator. It does not prove the config is correct for your network, certificates or application.</p></div>`
        : resultHTML(result, kind);
      if (kind !== 'validate') fillAnswer(resultHost, result.answer);
      const referenced = referencedLineNumbers(
        result.answer,
        result.validation?.stderr,
        result.validation?.stdout,
      );
      for (const finding of result.analysis?.findings || []) {
        if (finding.line) referenced.add(Number(finding.line));
      }
      for (const line of [...referenced]) {
        if (line < 1 || line > lineCount) referenced.delete(line);
      }
      markReferencedLines(codePanel, referenced);
      if (referencedPill) {
        referencedPill.hidden = referenced.size === 0;
        referencedPill.textContent = referenced.size ? `${referenced.size} referenced` : '';
      }
      resultHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      showError(error.message);
    } finally {
      setBusy(false);
    }
  };

  form.querySelector('[data-ai-action="ask"]').addEventListener('click', () => run('ask'));
  form.querySelector('[data-ai-action="verify"]').addEventListener('click', () => run('verify'));
  form.querySelector('[data-ai-action="validate"]').addEventListener('click', () => run('validate'));
  form.querySelector('[data-action="logout-ai"]').addEventListener('click', async () => {
    try {
      await logoutAi(status.csrf);
      await renderAi(view);
    } catch (error) {
      toast(error.message, { tone: 'danger' });
    }
  });
  consent.addEventListener('change', () => {
    form.querySelector('[data-ai-action="ask"]').disabled = !consent.checked;
    form.querySelector('[data-ai-action="verify"]').disabled = !consent.checked;
  });
  form.querySelector('[data-ai-action="ask"]').disabled = true;
  form.querySelector('[data-ai-action="verify"]').disabled = true;
  return null;
}
