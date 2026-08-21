// @ts-check
const vscode = acquireVsCodeApi();
const el = (id) => document.getElementById(id);

const input = el('input');
const menu = el('menu');
const menuList = el('menu-list');
const menuTitle = el('menu-title');

let state = { session: { messages: [] }, models: [], menuItems: [], config: {}, running: false };
let files = [];

/** Which popup is open, and where the trigger character started in the text. */
let popup = null; // { kind: 'model' | 'slash' | 'mention' | 'context', from: number }
let active = 0;

// ---------------------------------------------------------------- rendering

// renderMarkdown and escapeHtml are provided by markdown.js.

/** Wire up copy buttons, links and file references inside rendered markdown. */
function activateContent(container) {
  for (const button of container.querySelectorAll('.copy-code')) {
    button.onclick = () => {
      const code = button.closest('.code-block')?.dataset.code ?? '';
      navigator.clipboard.writeText(code).then(() => {
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1200);
      });
    };
  }
  for (const link of container.querySelectorAll('a[data-href]')) {
    link.onclick = (e) => {
      e.preventDefault();
      vscode.postMessage({ type: 'openExternal', url: link.dataset.href });
    };
  }
  for (const ref of container.querySelectorAll('.filelink')) {
    ref.onclick = () => vscode.postMessage({ type: 'openFile', path: ref.dataset.path });
  }
}

function renderMessage(message) {
  const div = document.createElement('div');
  div.className = `msg ${message.role}`;

  if (message.role === 'tool') {
    const dot = message.state === 'DONE' ? 'ok' : message.state === 'ERROR' ? 'err' : 'run';
    div.innerHTML = `<span class="badge ${dot}"></span><code>${escapeHtml(message.text)}</code>`;
    if (message.filePath) {
      div.classList.add('clickable');
      div.title = message.filePath;
      div.onclick = () => vscode.postMessage({ type: 'openFile', path: message.filePath });
    }
    return div;
  }

  if (message.role === 'usage') {
    div.textContent = message.text;
    return div;
  }

  if (message.role === 'changes' && message.files) {
    const head = document.createElement('div');
    head.className = 'changes-head';
    head.textContent = message.text;
    div.appendChild(head);

    for (const path of message.files) {
      const row = document.createElement('div');
      row.className = 'change-row';

      const name = document.createElement('span');
      name.className = 'change-file';
      name.textContent = path.split('/').pop();
      name.title = path;
      name.onclick = () => vscode.postMessage({ type: 'diffFile', path });
      row.appendChild(name);

      for (const [label, type] of [['Diff', 'diffFile'], ['Revert', 'revertFile']]) {
        const button = document.createElement('button');
        button.className = 'change-action';
        button.textContent = label;
        button.onclick = () => vscode.postMessage({ type, path });
        row.appendChild(button);
      }
      div.appendChild(row);
    }
    return div;
  }

  if (message.role === 'notice' && message.rule) {
    div.innerHTML = `<div>${renderMarkdown(message.text)}</div>`;
    const button = document.createElement('button');
    button.className = 'approve';
    button.textContent = `Allow ${message.rule} and retry`;
    button.onclick = () => {
      button.disabled = true;
      vscode.postMessage({ type: 'approve', rule: message.rule });
    };
    div.appendChild(button);
    return div;
  }

  div.innerHTML = renderMarkdown(message.text);
  activateContent(div);
  return div;
}

/** Avatar image when Google gives us one, initials otherwise. */
function paintAvatar(node, account, size) {
  node.replaceChildren();
  node.style.width = node.style.height = `${size}px`;
  node.style.fontSize = `${Math.round(size * 0.42)}px`;

  if (account.picture) {
    const img = document.createElement('img');
    img.src = account.picture;
    img.alt = '';
    // Offline or a dead URL must not leave an empty circle.
    img.onerror = () => {
      img.remove();
      node.textContent = account.initials;
    };
    node.appendChild(img);
  } else {
    node.textContent = account.initials;
  }
}

function renderAccount() {
  const account = state.account ?? { active: false, disconnected: false, initials: '?' };
  const label = el('account-label');

  paintAvatar(el('avatar'), account, 18);
  paintAvatar(el('avatar-big'), account, 40);

  label.textContent = account.active
    ? (account.name ?? account.email ?? 'Signed in')
    : account.disconnected ? 'Disconnected' : 'Sign in';
  el('account-bar').classList.toggle('inactive', !account.active);

  el('account-name').textContent = account.name ?? 'Antigravity';
  el('account-email').textContent = account.email ?? '';
  el('account-credits').textContent = account.credits ?? '';
  el('account-credits').hidden = !account.credits;

  const reviewOn = !!state.config?.editReview;
  el('review-state').textContent = reviewOn ? 'On' : 'Off';
  el('review-state').classList.toggle('on', reviewOn);

  // Signed out entirely: the only useful action is signing in.
  const signInOnly = !account.active && !account.disconnected;
  const alwaysAvailable = new Set(['signin', 'settings', 'toggleReview']);
  for (const button of document.querySelectorAll('.account-action')) {
    const action = button.dataset.action;
    button.hidden = (signInOnly && !alwaysAvailable.has(action))
      || (account.disconnected && action === 'signout');
  }
  el('account-signin').hidden = account.active;
}

function render() {
  renderAccount();
  const messages = state.session.messages ?? [];
  el('messages').replaceChildren(...messages.map(renderMessage));

  // Empty state centres title over the composer, like the IDE.
  document.body.classList.toggle('empty', messages.length === 0);
  el('title').textContent = 'Antigravity CLI';

  const selected = state.models.find((m) => m.id === state.selectedModel);
  el('model-label').textContent = selected ? selected.label : 'Model';

  // One button in that slot: send while idle, stop while a run is in flight.
  el('stop').hidden = !state.running;
  el('send').hidden = state.running;
  el('status').textContent = state.running ? 'Running...' : '';
  el('status').classList.toggle('running', state.running);
  updateSendState();

  const scroll = el('scroll');
  scroll.scrollTop = scroll.scrollHeight;
}

// ------------------------------------------------------------------- popups

function itemsFor(kind, query) {
  const q = query.toLowerCase();
  if (kind === 'model') {
    return state.models.map((m) => ({
      key: m.id,
      label: m.label,
      tag: m.fast ? 'Fast' : '',
      selected: m.id === state.selectedModel,
    }));
  }
  if (kind === 'context') {
    return [
      { key: 'media', label: 'Media', icon: 'media' },
      { key: 'mentions', label: 'Mentions', icon: 'at' },
      { key: 'actions', label: 'Actions', icon: 'check' },
    ];
  }
  if (kind === 'slash') {
    return state.menuItems
      .filter((i) => i.name.toLowerCase().includes(q))
      .map((i) => ({ key: i.name, label: i.name, description: i.description, icon: i.kind }));
  }
  return files.filter((f) => f.toLowerCase().includes(q)).map((f) => ({ key: f, label: f, icon: 'file' }));
}

const ICONS = { command: '&lt;/&gt;', skill: '&#9635;', file: '&#9906;', media: '&#9744;', at: '@', check: '&#9745;' };

function openPopup(kind, from) {
  popup = { kind, from };
  active = 0;
  drawPopup();
}

function closePopup() {
  popup = null;
  menu.hidden = true;
}

function currentQuery() {
  if (!popup || popup.from < 0) return '';
  return input.textContent.slice(popup.from + 1);
}

function drawPopup() {
  if (!popup) return;
  const items = itemsFor(popup.kind, currentQuery());
  if (items.length === 0) return closePopup();

  active = Math.min(active, items.length - 1);
  menuTitle.textContent = popup.kind === 'model' ? 'Model' : popup.kind === 'context' ? 'Add Context' : '';
  menuTitle.hidden = menuTitle.textContent === '';

  menuList.replaceChildren(
    ...items.map((item, index) => {
      const row = document.createElement('div');
      row.className = 'row' + (index === active ? ' active' : '') + (item.selected ? ' selected' : '');
      const icon = item.icon ? `<span class="icon">${ICONS[item.icon] ?? ''}</span>` : '';
      const tag = item.tag ? `<span class="tag">${item.tag}</span>` : '';
      const description = item.description
        ? `<span class="desc">${escapeHtml(item.description)}</span>`
        : '';
      row.innerHTML = `${icon}<span class="name">${escapeHtml(item.label)}</span>${tag}${description}`;
      row.onmousedown = (e) => {
        e.preventDefault();
        choose(item);
      };
      return row;
    }),
  );
  menu.hidden = false;
  menuList.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}

function choose(item) {
  const kind = popup?.kind;
  const from = popup?.from ?? -1;
  closePopup();

  if (kind === 'model') {
    vscode.postMessage({ type: 'config', key: 'model', value: item.key });
    return;
  }
  if (kind === 'context') {
    if (item.key === 'mentions') insertTrigger('@');
    if (item.key === 'actions') insertTrigger('/');
    return;
  }
  // Replace the trigger and its query with the chosen token.
  const text = input.textContent;
  const prefix = kind === 'slash' ? '/' : '@';
  input.textContent = text.slice(0, from) + prefix + item.key + ' ';
  placeCaretAtEnd();
  updateSendState();
}

function insertTrigger(char) {
  input.focus();
  input.textContent += char;
  placeCaretAtEnd();
  openPopup(char === '/' ? 'slash' : 'mention', input.textContent.length - 1);
  if (char === '@') vscode.postMessage({ type: 'searchFiles', query: '' });
}

function placeCaretAtEnd() {
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// ------------------------------------------------------------------ actions

function updateSendState() {
  const hasText = input.textContent.trim().length > 0;
  el('send').disabled = !hasText || state.running;
  input.classList.toggle('has-text', hasText);
}

function send() {
  const text = input.textContent.trim();
  if (!text || state.running) return;
  input.textContent = '';
  closePopup();
  updateSendState();
  vscode.postMessage({ type: 'send', text });
}

// ---------------------------------------------------------------- dictation

/**
 * Web Speech API. Electron ships the interface but not the Google API key the
 * recogniser needs, so `network` errors are expected in some builds — surface
 * that instead of failing silently.
 */
let recognition = null;

function setupDictation() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = el('mic');

  if (!SpeechRecognition) {
    mic.onclick = () => notifyDictation('unavailable');
    return;
  }

  mic.onclick = () => {
    if (recognition) {
      recognition.stop();
      return;
    }
    const rec = new SpeechRecognition();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;

    // Keep the text typed before dictation started; append what is heard.
    const base = input.textContent;
    rec.onresult = (event) => {
      let text = '';
      for (const result of event.results) text += result[0].transcript;
      input.textContent = (base ? base + ' ' : '') + text;
      updateSendState();
    };
    rec.onerror = (event) => {
      stopDictation();
      notifyDictation(event.error);
    };
    rec.onend = stopDictation;

    recognition = rec;
    mic.classList.add('recording');
    try {
      rec.start();
    } catch (error) {
      stopDictation();
      notifyDictation(String(error));
    }
  };
}

function stopDictation() {
  recognition = null;
  el('mic').classList.remove('recording');
  placeCaretAtEnd();
}

function notifyDictation(reason) {
  vscode.postMessage({ type: 'dictationUnavailable', reason });
}

setupDictation();

// ------------------------------------------------------------ account menu

const accountMenu = el('account-menu');

el('account-button').onclick = (e) => {
  e.stopPropagation();
  const account = state.account ?? {};
  // Signed out with nothing to show: go straight to signing in.
  if (!account.active && !account.disconnected) {
    vscode.postMessage({ type: 'account', action: 'signin' });
    return;
  }
  accountMenu.hidden = !accountMenu.hidden;
};

for (const button of document.querySelectorAll('.account-action')) {
  button.onclick = () => {
    accountMenu.hidden = true;
    vscode.postMessage({ type: 'account', action: button.dataset.action });
  };
}

document.addEventListener('click', (e) => {
  if (!accountMenu.hidden && !accountMenu.contains(e.target) && !el('account-bar').contains(e.target)) {
    accountMenu.hidden = true;
  }
});

el('send').onclick = send;
el('stop').onclick = () => vscode.postMessage({ type: 'stop' });
el('plus').onclick = () => (popup?.kind === 'context' ? closePopup() : openPopup('context', -1));
el('model-button').onclick = () => (popup?.kind === 'model' ? closePopup() : openPopup('model', -1));

input.addEventListener('input', () => {
  updateSendState();
  const text = input.textContent;
  const caret = text.length;

  if (popup && popup.from >= 0) {
    // Typing a space or deleting past the trigger ends the query.
    if (caret <= popup.from || /\s/.test(currentQuery())) closePopup();
    else {
      if (popup.kind === 'mention') vscode.postMessage({ type: 'searchFiles', query: currentQuery() });
      drawPopup();
    }
    return;
  }

  const last = text[caret - 1];
  const before = text[caret - 2];
  const atBoundary = caret === 1 || before === undefined || /\s/.test(before);
  if (last === '/' && atBoundary) openPopup('slash', caret - 1);
  if (last === '@' && atBoundary) {
    openPopup('mention', caret - 1);
    vscode.postMessage({ type: 'searchFiles', query: '' });
  }
});

input.addEventListener('keydown', (e) => {
  if (popup) {
    const items = itemsFor(popup.kind, currentQuery());
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      active = (active + 1) % items.length;
      return drawPopup();
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active - 1 + items.length) % items.length;
      return drawPopup();
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      return choose(items[active]);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      return closePopup();
    }
  }

  if (e.key === '/' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    return openPopup('model', -1);
  }
  // With useCtrlEnterToSend, Enter is a newline and Ctrl/Cmd+Enter sends.
  const ctrlToSend = state.config?.useCtrlEnterToSend;
  if (e.key === 'Enter' && (ctrlToSend ? (e.ctrlKey || e.metaKey) : !e.shiftKey)) {
    e.preventDefault();
    send();
  }
});

document.addEventListener('click', (e) => {
  if (popup && !menu.contains(e.target) && !el('bar').contains(e.target)) closePopup();
});

window.addEventListener('message', (e) => {
  if (e.data.type === 'insert') {
    input.focus();
    const current = input.textContent;
    input.textContent = current && !current.endsWith(' ') ? `${current} ${e.data.text} ` : `${current}${e.data.text} `;
    placeCaretAtEnd();
    updateSendState();
  }
  if (e.data.type === 'render') {
    state = e.data;
    render();
    if (popup?.kind === 'model') drawPopup();
  }
  if (e.data.type === 'files') {
    files = e.data.items;
    if (popup?.kind === 'mention') drawPopup();
  }
});

vscode.postMessage({ type: 'ready' });
