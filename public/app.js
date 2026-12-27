const PROVIDER_PRESETS = {
  openai: {
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    responseFormat: 'json_object',
    enableThinking: null,
  },
  deepseek: {
    name: 'DeepSeek',
    url: 'https://api.deepseek.com/chat/completions',
    responseFormat: 'json_object',
    enableThinking: null,
  },
  siliconflow: {
    name: 'SiliconFlow',
    url: 'https://api.siliconflow.cn/v1/chat/completions',
    responseFormat: 'json_object',
    enableThinking: null,
  },
  gemini: {
    name: 'Gemini (OpenAI 兼容)',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    responseFormat: 'json_object',
    enableThinking: null,
  },
  custom: {
    name: '自定义服务商',
    url: 'https://your-llm-endpoint.example.com/v1/chat/completions',
    responseFormat: 'json_object',
    enableThinking: null,
  },
};

const state = {
  config: null,
  defaults: { systemPrompts: '', userPrompts: '' },
  dirty: false,
};

const $ = (sel) => document.querySelector(sel);

function showToast(msg, type = 'ok') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function markDirty() {
  state.dirty = true;
  const btn = $('#saveAllBtn');
  btn.disabled = false;
  btn.textContent = '保存配置 *';
}

function clearDirty() {
  state.dirty = false;
  const btn = $('#saveAllBtn');
  btn.disabled = true;
  btn.textContent = '保存配置';
}

function randomId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function renderHeader(identity) {
  const badge = $('#authBadge');
  if (!identity) return;
  if (identity.bypass) {
    badge.className = 'badge badge-warn';
    badge.textContent = '本地开发绕过鉴权';
  } else {
    badge.className = 'badge badge-ok';
    badge.textContent = `Zero Trust: ${identity.email}`;
  }
}

function renderConnection() {
  $('#grpcUrlInput').value = location.origin;
  $('#securityKeyInput').value = state.config.securityKey || '';
  $('#agentVersionName').value = state.config.agentVersionName || '1.0';
  $('#agentVersionNumber').value = state.config.agentVersionNumber || 1;
  $('#updatedAt').textContent = state.config.updatedAt
    ? `上次更新：${new Date(state.config.updatedAt).toLocaleString('zh-CN')}`
    : '';
}

function renderProviders() {
  const list = $('#providersList');
  const empty = $('#providersEmpty');
  list.innerHTML = '';

  const providers = state.config.providers || [];
  empty.classList.toggle('hidden', providers.length > 0);

  providers.forEach((p, idx) => {
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-head">
        <div>
          <span class="item-title">${escapeHtml(p.name || '未命名服务商')}</span>
          <span class="item-sub">${escapeHtml(p.id)}</span>
        </div>
        <button type="button" class="btn btn-danger" data-del-provider="${idx}">删除</button>
      </div>
      <div class="grid-3">
        <div class="field">
          <label>服务商 ID</label>
          <input type="text" data-p="${idx}" data-k="id" value="${escapeAttr(p.id)}" />
        </div>
        <div class="field">
          <label>显示名称</label>
          <input type="text" data-p="${idx}" data-k="name" value="${escapeAttr(p.name)}" />
        </div>
        <div class="field">
          <label>API Key（留空或保持 ******** 不修改原密钥）</label>
          <input type="password" data-p="${idx}" data-k="apiKey" value="${escapeAttr(p.apiKey || '')}" placeholder="sk-..." />
        </div>
      </div>
      <div class="grid-3">
        <div class="field" style="grid-column: span 2;">
          <label>Chat Completions URL</label>
          <input type="url" data-p="${idx}" data-k="url" value="${escapeAttr(p.url)}" placeholder="https://api.openai.com/v1/chat/completions" />
        </div>
        <div class="field">
          <label>Temperature（可选）</label>
          <input type="number" step="0.1" min="0" max="2" data-p="${idx}" data-k="temperature" value="${p.temperature ?? ''}" placeholder="默认" />
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label>响应格式 (response_format)</label>
          <select data-p="${idx}" data-k="responseFormat">
            <option value="json_object" ${p.responseFormat !== 'none' ? 'selected' : ''}>json_object（推荐）</option>
            <option value="none" ${p.responseFormat === 'none' ? 'selected' : ''}>不发送（兼容部分模型）</option>
          </select>
        </div>
        <div class="field">
          <label>思考模式 (enableThinking)</label>
          <select data-p="${idx}" data-k="enableThinking">
            <option value="null" ${p.enableThinking == null ? 'selected' : ''}>默认（不发送参数）</option>
            <option value="false" ${p.enableThinking === false ? 'selected' : ''}>关闭/最小化 (reasoning_effort: minimal)</option>
            <option value="true" ${p.enableThinking === true ? 'selected' : ''}>开启（保留模型默认）</option>
          </select>
        </div>
      </div>
      <details>
        <summary>自定义 System / User Prompt 模板（留空使用 GTransAgent 默认模板）</summary>
        <div class="stack">
          <div class="field">
            <label>System Prompt</label>
            <textarea rows="4" data-p="${idx}" data-k="systemPrompts" placeholder="${escapeAttr(state.defaults.systemPrompts)}">${escapeHtml(p.systemPrompts || '')}</textarea>
          </div>
          <div class="field">
            <label>User Prompt（支持 {{targetLang}} {{srcLang}} {{glossarySensitive}} {{glossaryList}} {{original}}）</label>
            <textarea rows="6" data-p="${idx}" data-k="userPrompts" placeholder="${escapeAttr(state.defaults.userPrompts)}">${escapeHtml(p.userPrompts || '')}</textarea>
          </div>
        </div>
      </details>
    `;
    list.appendChild(card);
  });

  list.querySelectorAll('[data-p]').forEach((el) => {
    el.addEventListener('input', (e) => {
      const idx = Number(e.target.dataset.p);
      const key = e.target.dataset.k;
      let val = e.target.value;
      if (key === 'enableThinking') {
        val = val === 'null' ? null : val === 'true';
      } else if (key === 'temperature') {
        val = val === '' ? null : Number(val);
      }
      state.config.providers[idx][key] = val;
      markDirty();
      if (key === 'id' || key === 'name') renderEngines();
    });
  });

  list.querySelectorAll('[data-del-provider]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = Number(e.target.dataset.delProvider);
      const removed = state.config.providers[idx];
      if (!confirm(`确定删除服务商 "${removed.name}" 吗？`)) return;
      state.config.providers.splice(idx, 1);
      markDirty();
      renderProviders();
      renderEngines();
    });
  });
}

function renderEngines() {
  const list = $('#enginesList');
  const empty = $('#enginesEmpty');
  const testSelect = $('#testEngine');
  list.innerHTML = '';
  testSelect.innerHTML = '';

  const engines = state.config.engines || [];
  const providers = state.config.providers || [];
  empty.classList.toggle('hidden', engines.length > 0);

  engines.forEach((eng, idx) => {
    const providerOptions = providers
      .map(
        (p) =>
          `<option value="${escapeAttr(p.id)}" ${eng.providerId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.id)})</option>`
      )
      .join('');

    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-head">
        <div>
          <span class="item-title">${escapeHtml(eng.name || '未命名引擎')}</span>
          <span class="item-sub">${escapeHtml(eng.code)}</span>
        </div>
        <div class="btn-row">
          <label class="checkbox-label">
            <input type="checkbox" data-e="${idx}" data-k="enabled" ${eng.enabled ? 'checked' : ''} />
            启用
          </label>
          <button type="button" class="btn btn-danger" data-del-engine="${idx}">删除</button>
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label>Engine Code（客户端标识）</label>
          <input type="text" data-e="${idx}" data-k="code" value="${escapeAttr(eng.code)}" placeholder="gpt-4o-mini" />
        </div>
        <div class="field">
          <label>显示名称</label>
          <input type="text" data-e="${idx}" data-k="name" value="${escapeAttr(eng.name)}" placeholder="GPT-4o Mini" />
        </div>
        <div class="field">
          <label>所属服务商</label>
          <select data-e="${idx}" data-k="providerId">${providerOptions}</select>
        </div>
        <div class="field">
          <label>上游模型名称 (model)</label>
          <input type="text" data-e="${idx}" data-k="model" value="${escapeAttr(eng.model)}" placeholder="gpt-4o-mini / deepseek-chat" />
        </div>
      </div>
    `;
    list.appendChild(card);

    const opt = document.createElement('option');
    opt.value = eng.code;
    opt.textContent = `${eng.name} (${eng.code})${eng.enabled ? '' : ' [已禁用]'}`;
    testSelect.appendChild(opt);
  });

  if (engines.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '请先添加引擎';
    testSelect.appendChild(opt);
  }

  list.querySelectorAll('[data-e]').forEach((el) => {
    const evt = el.type === 'checkbox' ? 'change' : 'input';
    el.addEventListener(evt, (e) => {
      const idx = Number(e.target.dataset.e);
      const key = e.target.dataset.k;
      state.config.engines[idx][key] = el.type === 'checkbox' ? e.target.checked : e.target.value;
      markDirty();
    });
  });

  list.querySelectorAll('[data-del-engine]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = Number(e.target.dataset.delEngine);
      state.config.engines.splice(idx, 1);
      markDirty();
      renderEngines();
    });
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str);
}

async function init() {
  try {
    const data = await apiFetch('/admin/api/config');
    state.config = data.config;
    state.defaults = data.defaults || state.defaults;
    renderHeader(data.identity);
    renderConnection();
    renderProviders();
    renderEngines();
    clearDirty();
  } catch (err) {
    showToast(`加载配置失败：${err.message}`, 'err');
  }
}

// Connection field listeners
$('#securityKeyInput').addEventListener('input', (e) => {
  state.config.securityKey = e.target.value;
  markDirty();
});
$('#agentVersionName').addEventListener('input', (e) => {
  state.config.agentVersionName = e.target.value;
  markDirty();
});
$('#agentVersionNumber').addEventListener('input', (e) => {
  state.config.agentVersionNumber = Number(e.target.value) || 1;
  markDirty();
});

// Copy buttons
document.querySelectorAll('[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = $(btn.dataset.copy);
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.value);
      showToast('已复制到剪贴板');
    } catch {
      target.select();
      document.execCommand('copy');
      showToast('已复制');
    }
  });
});

// Regenerate Security Key
$('#regenKeyBtn').addEventListener('click', async () => {
  if (!confirm('重新生成 Security Key 会使所有已连接的 Gaminik 客户端需要重新填写密钥，确定继续吗？')) return;
  try {
    const data = await apiFetch('/admin/api/security-key/regenerate', { method: 'POST' });
    state.config.securityKey = data.securityKey;
    state.config.updatedAt = data.updatedAt;
    renderConnection();
    showToast('已生成并保存新的 Security Key');
  } catch (err) {
    showToast(`生成失败：${err.message}`, 'err');
  }
});

// Add provider
$('#addProviderBtn').addEventListener('click', () => {
  const presetKey = $('#providerPreset').value || 'custom';
  const preset = PROVIDER_PRESETS[presetKey] || PROVIDER_PRESETS.custom;
  state.config.providers.push({
    id: randomId(presetKey),
    name: preset.name,
    url: preset.url,
    apiKey: '',
    responseFormat: preset.responseFormat,
    enableThinking: preset.enableThinking,
    temperature: null,
    systemPrompts: '',
    userPrompts: '',
  });
  $('#providerPreset').value = '';
  markDirty();
  renderProviders();
  renderEngines();
});

// Add engine
$('#addEngineBtn').addEventListener('click', () => {
  const firstProvider = state.config.providers[0];
  if (!firstProvider) {
    showToast('请先添加一个 LLM 服务商', 'err');
    return;
  }
  state.config.engines.push({
    code: randomId('llm'),
    name: '新翻译引擎',
    providerId: firstProvider.id,
    model: 'gpt-4o-mini',
    enabled: true,
  });
  markDirty();
  renderEngines();
});

// Save all config
$('#saveAllBtn').addEventListener('click', async () => {
  const btn = $('#saveAllBtn');
  btn.disabled = true;
  try {
    const data = await apiFetch('/admin/api/config', {
      method: 'PUT',
      body: JSON.stringify(state.config),
    });
    state.config = data.config;
    renderConnection();
    renderProviders();
    renderEngines();
    clearDirty();
    showToast('配置已保存到 Workers KV');
  } catch (err) {
    btn.disabled = false;
    showToast(`保存失败：${err.message}`, 'err');
  }
});

// Online translation test
$('#runTestBtn').addEventListener('click', async () => {
  const engineCode = $('#testEngine').value;
  if (!engineCode) {
    showToast('请先添加并保存引擎', 'err');
    return;
  }
  if (state.dirty) {
    showToast('提示：测试使用的是已保存的配置，请先保存最新改动', 'err');
  }

  const btn = $('#runTestBtn');
  const meta = $('#testMeta');
  const out = $('#testOutput');
  btn.disabled = true;
  meta.textContent = '请求中…';
  out.classList.add('hidden');

  try {
    const data = await apiFetch('/admin/api/test', {
      method: 'POST',
      body: JSON.stringify({
        engineCode,
        sourceLang: $('#testSourceLang').value,
        targetLang: $('#testTargetLang').value,
        text: $('#testText').value,
        customPrompt: $('#testCustomPrompt').value,
      }),
    });
    meta.textContent = `成功 · ${data.latencyMs} ms`;
    out.textContent = data.result;
    out.classList.remove('hidden');
  } catch (err) {
    meta.textContent = '测试失败';
    out.textContent = err.message;
    out.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

init();
