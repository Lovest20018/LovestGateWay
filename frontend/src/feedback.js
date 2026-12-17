// L2 floating feedback: transient toasts and batch progress dock.
// The module is DOM-safe to import in Node; elements are created lazily on first use.
const TOAST_TONES = new Set(['info', 'success', 'warn', 'error']);
const RESULT_TONES = new Set(['good', 'warn', 'error', 'neutral']);
const DEFAULT_TOAST_DURATION = 2800;
const RESULT_DURATION_SUCCESS = 2600;
const RESULT_DURATION_ISSUES = 5200;
const RESULT_DURATION_ABORTED = 4200;
const EXIT_FALLBACK = 240;
const activeToasts = new Map();
let root = null;
let toastStack = null;
let progressStack = null;

function durationOf(value, fallback) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (Number.isNaN(number)) return fallback;
  if (!Number.isFinite(number)) return number > 0 ? Infinity : 0;
  return Math.max(0, number);
}

function countOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function canUseDom() {
  return typeof document !== 'undefined' && Boolean(document.body);
}

function ensureRoot() {
  if (root && root.isConnected) return;
  root = document.createElement('div');
  root.className = 'ui-feedback-layer';
  toastStack = document.createElement('div');
  toastStack.className = 'ui-toast-stack';
  progressStack = document.createElement('div');
  progressStack.className = 'ui-progress-stack';
  root.append(toastStack, progressStack);
  document.body.append(root);
}

function cleanupRoot() {
  if (!root || !toastStack || !progressStack) return;
  if (toastStack.children.length || progressStack.children.length) return;
  root.remove();
  root = toastStack = progressStack = null;
}

function removeAfterExit(node) {
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    if (node.isConnected) node.remove();
    cleanupRoot();
  };
  node.addEventListener('transitionend', remove, { once: true });
  node.addEventListener('animationend', remove, { once: true });
  setTimeout(remove, EXIT_FALLBACK);
}

export function showToast(message, options = {}) {
  if (!canUseDom()) return null;
  const text = String(message ?? '').trim();
  if (!text) return null;
  const opts = typeof options === 'string' ? { tone: options } : (options || {});
  const tone = TOAST_TONES.has(opts.tone) ? opts.tone : 'info';
  const duration = durationOf(opts.duration, DEFAULT_TOAST_DURATION);
  const key = opts.key ?? `${tone}|${text}`;
  const existing = activeToasts.get(key);
  if (existing) {
    existing.update({ text, tone, duration });
    existing.repeat();
    return existing;
  }

  ensureRoot();
  const node = document.createElement('div');
  node.className = 'ui-toast';
  node.dataset.tone = tone;
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  const messageNode = document.createElement('span');
  messageNode.className = 'ui-toast-message';
  messageNode.textContent = text;
  const countNode = document.createElement('span');
  countNode.className = 'ui-toast-count';
  countNode.hidden = true;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'ui-toast-close';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  node.append(messageNode, countNode, close);

  let currentText = text;
  let currentTone = tone;
  let currentDuration = duration;
  let count = 1;
  let dismissed = false;
  let timer = null;
  let remaining = currentDuration;
  let startedAt = 0;

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };
  const armTimer = () => {
    if (dismissed || !(remaining > 0) || !Number.isFinite(remaining)) return;
    startedAt = Date.now();
    timer = setTimeout(() => dismiss(), remaining);
  };
  const restartTimer = () => {
    clearTimer();
    remaining = currentDuration;
    armTimer();
  };
  const pauseTimer = () => {
    if (!timer) return;
    clearTimer();
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  };
  const resumeTimer = () => {
    if (timer || dismissed || !(remaining > 0)) return;
    armTimer();
  };
  const renderCount = () => {
    countNode.hidden = count < 2;
    countNode.textContent = count < 2 ? '' : `×${count}`;
  };
  function dismiss() {
    if (dismissed) return handle;
    dismissed = true;
    clearTimer();
    if (activeToasts.get(key) === handle) activeToasts.delete(key);
    node.classList.add('is-leaving');
    removeAfterExit(node);
    return handle;
  }
  function update(patch = {}) {
    if (dismissed) return handle;
    if (patch.text !== undefined) {
      currentText = String(patch.text);
      messageNode.textContent = currentText;
    }
    if (patch.tone !== undefined) {
      currentTone = TOAST_TONES.has(patch.tone) ? patch.tone : 'info';
      node.dataset.tone = currentTone;
    }
    if (patch.duration !== undefined) currentDuration = durationOf(patch.duration, DEFAULT_TOAST_DURATION);
    restartTimer();
    return handle;
  }
  const handle = {
    element: node,
    dismiss,
    update,
    repeat() {
      if (dismissed) return handle;
      count += 1;
      renderCount();
      return handle;
    },
    get text() { return currentText; },
    get tone() { return currentTone; },
  };
  close.addEventListener('click', () => dismiss());
  node.addEventListener('pointerenter', pauseTimer);
  node.addEventListener('pointerleave', resumeTimer);
  node.addEventListener('focusin', pauseTimer);
  node.addEventListener('focusout', event => { if (!node.contains(event.relatedTarget)) resumeTimer(); });
  activeToasts.set(key, handle);
  toastStack.append(node);
  armTimer();
  return handle;
}

export const toast = Object.assign(
  (message, options) => showToast(message, options),
  {
    info: (message, options = {}) => showToast(message, { ...options, tone: 'info' }),
    success: (message, options = {}) => showToast(message, { ...options, tone: 'success' }),
    warn: (message, options = {}) => showToast(message, { ...options, tone: 'warn' }),
    error: (message, options = {}) => showToast(message, { ...options, tone: 'error' }),
  },
);

function noopTask() {
  const handle = {
    update: () => handle,
    complete: () => handle,
    abort: () => handle,
    dismiss: () => handle,
    get state() { return { phase: 'idle' }; },
  };
  return handle;
}

function normalizeResult(result) {
  if (typeof result === 'string') return { summary: result };
  return result && typeof result === 'object' ? result : {};
}

export function createProgressTask(options = {}) {
  if (!canUseDom()) return noopTask();
  ensureRoot();
  const onStop = typeof options.onStop === 'function' ? options.onStop : null;
  const state = {
    title: options.title === undefined ? '处理中' : String(options.title),
    total: countOf(options.total),
    completed: countOf(options.completed),
    failed: countOf(options.failed),
    timedOut: countOf(options.timedOut),
    onStop,
    cancellable: options.cancellable === undefined ? Boolean(onStop) : Boolean(options.cancellable),
    stopping: false,
  };
  let phase = 'running';
  let dismissed = false;
  let autoTimer = null;
  let autoRemaining = 0;
  let autoStartedAt = 0;

  const node = document.createElement('div');
  node.className = 'ui-progress-task';
  node.dataset.state = 'running';
  node.dataset.tone = 'neutral';
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');

  const head = document.createElement('div');
  head.className = 'ui-progress-head';
  const titleNode = document.createElement('span');
  titleNode.className = 'ui-progress-title';
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.className = 'btn btn-ghost ui-progress-stop';
  stop.textContent = '停止';
  const dismissButton = document.createElement('button');
  dismissButton.type = 'button';
  dismissButton.className = 'btn btn-ghost ui-progress-dismiss';
  dismissButton.setAttribute('aria-label', '关闭进度');
  dismissButton.textContent = '×';
  dismissButton.hidden = true;
  head.append(titleNode, stop, dismissButton);

  const body = document.createElement('div');
  body.className = 'ui-progress-body';
  const track = document.createElement('div');
  track.className = 'ui-progress-track';
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  const fill = document.createElement('span');
  fill.className = 'ui-progress-fill';
  track.append(fill);
  const meta = document.createElement('div');
  meta.className = 'ui-progress-meta';
  const count = document.createElement('span');
  count.className = 'ui-progress-count';
  const issues = document.createElement('span');
  issues.className = 'ui-progress-issues';
  const failed = document.createElement('span');
  failed.dataset.issue = 'failed';
  const timedOut = document.createElement('span');
  timedOut.dataset.issue = 'timedOut';
  issues.append(failed, timedOut);
  meta.append(count, issues);
  body.append(track, meta);

  const summary = document.createElement('p');
  summary.className = 'ui-progress-summary';
  summary.hidden = true;
  node.append(head, body, summary);
  progressStack.append(node);

  function render() {
    titleNode.textContent = state.title || '处理中';
    count.textContent = `${state.completed}/${state.total}`;
    failed.textContent = state.failed > 0 ? `失败 ${state.failed}` : '';
    failed.hidden = !(state.failed > 0);
    timedOut.textContent = state.timedOut > 0 ? `超时 ${state.timedOut}` : '';
    timedOut.hidden = !(state.timedOut > 0);
    issues.hidden = !(state.failed > 0 || state.timedOut > 0);
    const percent = state.total > 0 ? Math.min(100, Math.max(0, (state.completed / state.total) * 100)) : 0;
    fill.style.width = `${percent.toFixed(1)}%`;
    track.setAttribute('aria-valuenow', String(Math.round(percent)));
    let valueText = `已完成 ${state.completed}/${state.total}`;
    if (state.failed > 0) valueText += `，失败 ${state.failed}`;
    if (state.timedOut > 0) valueText += `，超时 ${state.timedOut}`;
    track.setAttribute('aria-valuetext', valueText);
    stop.hidden = !state.cancellable;
    stop.disabled = state.stopping;
    stop.textContent = state.stopping ? '正在停止…' : '停止';
    stop.setAttribute('aria-label', `停止${state.title || '任务'}`);
  }

  function clearAutoTimer() {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
  }

  function armAutoTimer() {
    if (dismissed || !(autoRemaining > 0) || !Number.isFinite(autoRemaining)) return;
    autoStartedAt = Date.now();
    autoTimer = setTimeout(() => dismiss(), autoRemaining);
  }

  function pauseAutoTimer() {
    if (!autoTimer) return;
    clearAutoTimer();
    autoRemaining = Math.max(0, autoRemaining - (Date.now() - autoStartedAt));
  }

  function resumeAutoTimer() {
    if (autoTimer || dismissed || !(autoRemaining > 0)) return;
    armAutoTimer();
  }

  function dismiss() {
    if (dismissed) return controller;
    dismissed = true;
    clearAutoTimer();
    autoRemaining = 0;
    node.classList.add('is-leaving');
    removeAfterExit(node);
    return controller;
  }

  function finish(kind, resultInput) {
    if (phase !== 'running' || dismissed) return controller;
    const result = normalizeResult(resultInput);
    if ('failed' in result) state.failed = countOf(result.failed);
    if ('timedOut' in result) state.timedOut = countOf(result.timedOut);
    if ('completed' in result) state.completed = countOf(result.completed);
    if ('total' in result) state.total = countOf(result.total);
    if ('title' in result && result.title !== undefined) state.title = String(result.title);
    titleNode.textContent = state.title || '处理中';
    phase = kind;
    const hasIssues = state.failed > 0 || state.timedOut > 0;
    const fallbackTone = kind === 'aborted' ? 'warn' : state.failed > 0 ? 'error' : state.timedOut > 0 ? 'warn' : 'good';
    const tone = RESULT_TONES.has(result.tone) ? result.tone : fallbackTone;
    node.dataset.state = kind;
    node.dataset.tone = tone;
    node.classList.add('is-summary');
    body.setAttribute('aria-hidden', 'true');
    stop.hidden = true;
    dismissButton.hidden = false;
    const custom = result.summary ?? result.message;
    let text;
    if (custom !== undefined && custom !== null && String(custom).trim()) {
      text = String(custom);
    } else {
      const parts = [kind === 'aborted' ? '已停止' : '已完成'];
      if (state.total > 0) parts.push(`${state.completed}/${state.total}`);
      if (state.failed > 0) parts.push(`失败 ${state.failed}`);
      if (state.timedOut > 0) parts.push(`超时 ${state.timedOut}`);
      text = parts.join(' · ');
    }
    summary.textContent = text;
    summary.hidden = false;
    const fallback = kind === 'aborted' ? RESULT_DURATION_ABORTED : hasIssues ? RESULT_DURATION_ISSUES : RESULT_DURATION_SUCCESS;
    const duration = durationOf(result.duration, fallback);
    clearAutoTimer();
    autoRemaining = duration > 0 && Number.isFinite(duration) ? duration : 0;
    if (autoRemaining > 0) armAutoTimer();
    return controller;
  }

  function update(patch = {}) {
    if (phase !== 'running' || dismissed) return controller;
    if ('title' in patch && patch.title !== undefined) state.title = String(patch.title);
    if ('total' in patch) state.total = countOf(patch.total);
    if ('completed' in patch) state.completed = countOf(patch.completed);
    if ('failed' in patch) state.failed = countOf(patch.failed);
    if ('timedOut' in patch) state.timedOut = countOf(patch.timedOut);
    if ('onStop' in patch) state.onStop = typeof patch.onStop === 'function' ? patch.onStop : null;
    if ('cancellable' in patch) state.cancellable = Boolean(patch.cancellable);
    render();
    return controller;
  }

  const controller = {
    element: node,
    update,
    complete: result => finish('done', result),
    abort: result => finish('aborted', result),
    dismiss,
    get state() {
      return {
        title: state.title,
        total: state.total,
        completed: state.completed,
        failed: state.failed,
        timedOut: state.timedOut,
        cancellable: state.cancellable,
        phase,
        dismissed,
      };
    },
  };

  stop.addEventListener('click', () => {
    if (!state.cancellable || phase !== 'running' || state.stopping) return;
    state.stopping = true;
    render();
    try {
      if (state.onStop) state.onStop(controller);
      else controller.abort();
    } catch {
      controller.abort({ summary: '已停止' });
    }
  });
  dismissButton.addEventListener('click', () => dismiss());
  node.addEventListener('pointerenter', pauseAutoTimer);
  node.addEventListener('pointerleave', resumeAutoTimer);
  node.addEventListener('focusin', pauseAutoTimer);
  node.addEventListener('focusout', event => { if (!node.contains(event.relatedTarget)) resumeAutoTimer(); });
  render();
  return controller;
}

export function updateProgressTask(task, patch) {
  return task && typeof task.update === 'function' ? task.update(patch) : task;
}

export function completeProgressTask(task, result) {
  return task && typeof task.complete === 'function' ? task.complete(result) : task;
}

export function abortProgressTask(task, result) {
  return task && typeof task.abort === 'function' ? task.abort(result) : task;
}
