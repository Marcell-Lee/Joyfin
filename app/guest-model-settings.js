import {
  defaultGuestEndpoint, defaultGuestModelName, guestInsightMaxPages, normalizeGuestEndpoint,
} from './guest-model.js';

export function createGuestModelSettings({
  panel,
  load,
  save,
  test,
  allowOfficialAutomatic = true,
  officialAvailable = true,
  personalOnly = false,
  onChange = () => {},
}) {
  const $ = id => panel.querySelector(`#${id}`);
  const form = $('guest-model-settings-form');
  const source = $('guest-model-source');
  const official = source.querySelector('[value="official"]');
  const personal = source.querySelector('[value="personal"]');
  const personalSettings = $('guest-model-personal');
  const key = $('guest-model-key');
  const url = $('guest-model-url');
  const name = $('guest-model-name');
  const reset = $('guest-model-reset');
  const keyHelp = $('guest-model-key-help');
  const defaultKeyHelp = '密钥仅保存在本机。原文和对话会直接发给你选择的服务商，使用你的额度。';
  const testButton = $('guest-model-test');
  const clearButton = $('guest-model-clear');
  const insights = $('guest-model-insights');
  const automatic = $('guest-model-automatic');
  const previous = $('guest-model-previous');
  const next = $('guest-model-next');
  for (const select of [previous, next]) {
    select.replaceChildren(...Array.from({ length: guestInsightMaxPages + 1 },
      (_, pages) => new Option(`${pages} 页`, String(pages))));
  }
  const status = $('guest-model-status');
  const saveButton = $('guest-model-save');
  const insightHelp = $('guest-model-insight-help');
  const defaultInsightHelp = insightHelp.textContent;

  let revision = 0;
  let ready = false;
  let busy = false;
  let hasKey = false;
  let savedUrl;
  let lastUrl;
  let discardedKey = false;
  let clearKey = false;
  let pendingSave;
  let connectionTest;
  if (personalOnly) {
    source.hidden = true;
    $('guest-model-connection').hidden = false;
    $('guest-model-legend').textContent = '我的模型';
    $('guest-model-key-label').textContent = 'API Key';
    $('guest-model-key-label').classList.remove('visually-hidden');
    keyHelp.textContent = defaultKeyHelp;
    reset.addEventListener('click', () => {
      if (!ready || busy) return;
      url.value = defaultGuestEndpoint;
      name.value = defaultGuestModelName;
      updated();
    });
  } else if (!officialAvailable) {
    $('guest-official-model-help').textContent = '当前站点未开放官方模型';
  }

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : '';
  }

  function endpoint() {
    try { return normalizeGuestEndpoint(url.value); }
    catch { return null; }
  }

  function connection() {
    return personalOnly ? { url: url.value.trim(), name: name.value.trim() } : {};
  }

  function renderControls() {
    const personalSelected = personal.checked;
    const canReuse = hasKey && !clearKey && (!personalOnly || Boolean(savedUrl) && endpoint() === savedUrl);
    const privateKeyAvailable = Boolean(key.value.trim()) || canReuse;
    if (personalOnly) {
      keyHelp.textContent = (hasKey || discardedKey) && !canReuse && !clearKey && !key.value.trim()
        ? '接口地址已更改，请填写新地址对应的密钥。原密钥不会发往新地址。'
        : defaultKeyHelp;
    }
    const canUseAutomatic = personalSelected || officialAvailable && allowOfficialAutomatic;
    source.disabled = insights.disabled = !ready || busy;
    personalSettings.hidden = !personalSelected;
    personalSettings.disabled = !ready || busy || !personalSelected;
    key.placeholder = canReuse ? '已保存，留空沿用' : '粘贴你的 API Key';
    clearButton.hidden = !hasKey || clearKey;
    testButton.disabled = !privateKeyAvailable;
    automatic.disabled = !canUseAutomatic;
    previous.disabled = next.disabled = !canUseAutomatic || !automatic.checked;
    saveButton.disabled = !ready || busy || personalSelected && !privateKeyAvailable && !clearKey;
    insightHelp.textContent = canUseAutomatic ? defaultInsightHelp
      : '当前官方模型不提供自动洞察。可切换到自己的 API Key。';
  }

  function showSaved(saved) {
    personal.checked = personalOnly || saved.source === 'personal';
    official.checked = !personal.checked;
    hasKey = Boolean(saved.hasKey ?? saved.key);
    key.value = '';
    if (personalOnly) {
      url.value = saved.url ?? defaultGuestEndpoint;
      name.value = saved.name ?? defaultGuestModelName;
      savedUrl = endpoint();
      discardedKey = false;
      lastUrl = url.value;
    }
    clearKey = false;
    automatic.checked = saved.automatic === true;
    previous.value = String(saved.previous ?? 0);
    next.value = String(saved.next ?? 0);
  }

  function close() {
    revision++;
    connectionTest?.abort();
    connectionTest = undefined;
    ready = false;
    busy = false;
    key.value = '';
    renderControls();
  }

  async function render({ preferPersonal = false } = {}) {
    close();
    const current = revision;
    showStatus('正在读取设置…');
    try {
      await pendingSave?.catch(() => {});
      const saved = await load();
      if (current !== revision) return;
      showSaved(saved);
      if (preferPersonal) personal.checked = true;
      ready = true;
      showStatus('');
    } catch {
      if (current !== revision) return;
      showStatus('暂时无法读取设置，请重新打开此页。', true);
    } finally {
      if (current === revision) renderControls();
    }
  }

  function updated() {
    const changed = personalOnly && lastUrl !== url.value;
    if (changed) {
      if (key.value.trim()) discardedKey = true;
      lastUrl = url.value;
      key.value = '';
    }
    if (key.value.trim()) clearKey = false;
    showStatus(clearKey ? '保存设置后移除个人密钥。' : '');
    renderControls();
  }
  form.addEventListener('input', updated);

  clearButton.addEventListener('click', () => {
    if (busy || !hasKey) return;
    clearKey = true;
    key.value = '';
    if (personalOnly) automatic.checked = false;
    else official.checked = true;
    showStatus('保存设置后移除个人密钥。');
    renderControls();
    (personalOnly ? saveButton : official).focus();
  });

  testButton.addEventListener('click', async () => {
    if (!ready || busy || testButton.disabled) return;
    const current = revision;
    const controller = new AbortController();
    connectionTest = controller;
    busy = true;
    showStatus(personalOnly ? '正在测试连接…' : '正在连接 DeepSeek…');
    renderControls();
    try {
      await test({ ...connection(), key: key.value.trim(), signal: controller.signal });
      if (revision === current) showStatus(personalOnly ? '连接成功。' : 'DeepSeek 连接成功。');
    } catch (error) {
      if (revision === current) showStatus(error.message || '连接失败，请重试。', true);
    } finally {
      if (revision === current) {
        connectionTest = undefined;
        busy = false;
        renderControls();
      }
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saveButton.disabled) return;
    const current = revision;
    const draft = {
      ...connection(),
      source: personal.checked ? 'personal' : 'official',
      key: personal.checked ? key.value.trim() : '',
      clearKey,
      automatic: automatic.checked,
      previous: Number(previous.value),
      next: Number(next.value),
    };
    busy = true;
    showStatus('正在保存…');
    renderControls();
    const write = Promise.resolve().then(() => save(draft));
    pendingSave = write;
    try {
      const saved = await write;
      onChange(saved);
      if (revision === current) {
        showSaved(saved);
        showStatus('设置已保存。');
      }
    } catch (error) {
      if (revision === current) showStatus(error.message || '保存失败，请重试。', true);
    } finally {
      if (pendingSave === write) pendingSave = undefined;
      if (revision === current) {
        busy = false;
        renderControls();
      }
    }
  });

  return { render, close };
}
