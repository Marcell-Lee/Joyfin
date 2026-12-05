function unfence(value) {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function parseJsonContent(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  const text = unfence(value);
  if (!/^[\[{]/.test(text)) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function jsonSpanEnd(text, start) {
  const stack = [];
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === '{') stack.push('}');
    else if (character === '[') stack.push(']');
    else if (character === '}' || character === ']') {
      if (stack.pop() !== character) return null;
      if (!stack.length) return index;
    }
  }
  return null;
}

export function previewStringParts(value) {
  const text = String(value);
  const whole = parseJsonContent(text);
  if (whole) return [{ type: 'json', text: JSON.stringify(whole, null, 2) }];

  const parts = [];
  let cursor = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== '{' && text[index] !== '[') continue;
    const end = jsonSpanEnd(text, index);
    if (end == null) continue;
    let parsed;
    try {
      parsed = JSON.parse(text.slice(index, end + 1));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    if (index > cursor) parts.push({ type: 'text', text: text.slice(cursor, index) });
    parts.push({ type: 'json', text: JSON.stringify(parsed, null, 2) });
    index = end;
    cursor = end + 1;
  }
  if (!parts.length) return [{ type: 'text', text }];
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
}

function jsonNode(doc, key, value, depth, openDepth) {
  if (!value || typeof value !== 'object') {
    const row = doc.createElement('div');
    row.className = 'json-leaf';
    if (key !== undefined) {
      const label = doc.createElement('span');
      label.className = 'json-key';
      label.textContent = `${key}: `;
      row.append(label);
    }
    const output = doc.createElement('code');
    output.className = 'json-value';
    output.dataset.type = value === null ? 'null' : typeof value;
    output.textContent = JSON.stringify(value);
    row.append(output);
    return row;
  }

  const details = doc.createElement('details');
  details.className = 'json-node';
  details.open = depth < openDepth;
  const summary = doc.createElement('summary');
  summary.className = 'json-summary';
  if (key !== undefined) {
    const label = doc.createElement('span');
    label.className = 'json-key';
    label.textContent = `${key}: `;
    summary.append(label);
  }
  const type = doc.createElement('span');
  type.className = 'json-type';
  type.textContent = Array.isArray(value)
    ? `[${value.length}]`
    : `{${Object.keys(value).length}}`;
  summary.append(type);

  const children = doc.createElement('div');
  children.className = 'json-children';
  const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
  for (const [childKey, childValue] of entries) {
    children.append(jsonNode(doc, childKey, childValue, depth + 1, openDepth));
  }
  details.append(summary, children);
  return details;
}

function previewNode(doc, key, value, depth, openDepth) {
  if (!value || typeof value !== 'object') {
    const row = doc.createElement('div');
    row.className = 'json-preview-leaf';
    if (key !== undefined) {
      const label = doc.createElement('span');
      label.className = 'json-preview-key';
      label.textContent = `${key}:`;
      row.append(label);
    }
    if (typeof value === 'string') {
      for (const part of previewStringParts(value)) {
        const output = doc.createElement('pre');
        output.className = part.type === 'json' ? 'json-preview-part json-preview-json' : 'json-preview-part json-preview-text';
        output.textContent = part.text;
        row.append(output);
      }
    } else {
      const output = doc.createElement('code');
      output.className = 'json-value';
      output.dataset.type = value === null ? 'null' : typeof value;
      output.textContent = JSON.stringify(value);
      row.append(output);
    }
    return row;
  }

  const details = doc.createElement('details');
  details.className = 'json-node';
  details.open = depth < openDepth;
  const summary = doc.createElement('summary');
  summary.className = 'json-summary';
  if (key !== undefined) {
    const label = doc.createElement('span');
    label.className = 'json-key';
    label.textContent = `${key}: `;
    summary.append(label);
  }
  const type = doc.createElement('span');
  type.className = 'json-type';
  type.textContent = Array.isArray(value)
    ? `[${value.length}]`
    : `{${Object.keys(value).length}}`;
  summary.append(type);

  const children = doc.createElement('div');
  children.className = 'json-children';
  const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
  for (const [childKey, childValue] of entries) {
    children.append(previewNode(doc, childKey, childValue, depth + 1, openDepth));
  }
  details.append(summary, children);
  return details;
}

export function createJsonTree(value, { document: doc = globalThis.document, openDepth = 1 } = {}) {
  const viewer = doc.createElement('div');
  viewer.className = 'json-viewer';
  const toolbar = doc.createElement('div');
  toolbar.className = 'json-toolbar';
  const modes = doc.createElement('div');
  modes.className = 'json-toolbar-group';
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'JSON 显示模式');
  const modeButtons = new Map();
  for (const [mode, text] of [['tree', '结构'], ['preview', '预览']]) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.jsonMode = mode;
    button.textContent = text;
    button.setAttribute('aria-pressed', String(mode === 'tree'));
    modes.append(button);
    modeButtons.set(mode, button);
  }
  const actions = doc.createElement('div');
  actions.className = 'json-toolbar-group';
  for (const [action, text] of [['open', '全部展开'], ['close', '全部折叠']]) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.jsonAction = action;
    button.textContent = text;
    button.onclick = () => {
      for (const node of viewer.querySelectorAll('details.json-node')) node.open = action === 'open';
    };
    actions.append(button);
  }
  toolbar.append(modes, actions);
  const tree = doc.createElement('div');
  tree.className = 'json-tree';
  tree.append(jsonNode(doc, undefined, value, 0, openDepth));
  const preview = doc.createElement('div');
  preview.className = 'json-preview';
  preview.hidden = true;
  let previewReady = false;
  function setMode(mode) {
    tree.hidden = mode !== 'tree';
    preview.hidden = mode !== 'preview';
    actions.hidden = mode !== 'tree';
    for (const [name, button] of modeButtons) button.setAttribute('aria-pressed', String(name === mode));
    if (mode === 'preview' && !previewReady) {
      preview.replaceChildren(previewNode(doc, undefined, value, 0, openDepth));
      previewReady = true;
    }
  }
  for (const [mode, button] of modeButtons) button.onclick = () => setMode(mode);
  viewer.append(toolbar, tree, preview);
  return viewer;
}

export function createValueBlock(title, value, { document: doc = globalThis.document, openDepth = 1 } = {}) {
  const section = doc.createElement('section');
  section.className = 'node-block';
  if (title) {
    const heading = doc.createElement('h3');
    heading.textContent = title;
    section.append(heading);
  }
  const structured = parseJsonContent(value);
  if (structured) {
    section.append(createJsonTree(structured, { document: doc, openDepth }));
    const raw = doc.createElement('details');
    raw.className = 'json-raw';
    const summary = doc.createElement('summary');
    summary.textContent = '原始 JSON';
    const content = doc.createElement('pre');
    content.textContent = typeof value === 'string'
      ? unfence(value)
      : JSON.stringify(value, null, 2);
    raw.append(summary, content);
    section.append(raw);
  } else {
    const content = doc.createElement('pre');
    content.className = 'plain-value';
    content.tabIndex = 0;
    content.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    section.append(content);
  }
  return section;
}
