export const LANGUAGE_DEPTHS = Object.freeze([
  'plain',
  'daily',
  'professional',
  'academic',
]);

export const DEFAULT_LANGUAGE_DEPTH = 'daily';

export const LANGUAGE_DEPTH_LABELS = Object.freeze({
  plain: '通俗易懂',
  daily: '日常交流',
  professional: '适度专业',
  academic: '学术严谨',
});

export function createReaderProfileClient(request) {
  let profile = null;
  let loading = null;

  async function load({ force = false } = {}) {
    if (profile && !force) return profile;
    loading ??= request('/api/reader-profile')
      .then(value => {
        profile = value;
        return value;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  async function update({ languageDepth = DEFAULT_LANGUAGE_DEPTH, companionPreference = '', surveyStatus = 'completed' }) {
    const current = await load();
    profile = await request('/api/reader-profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        languageDepth,
        companionPreference,
        surveyStatus,
        version: current.version,
      }),
    });
    return profile;
  }

  async function skip() {
    return update({ languageDepth: profile?.languageDepth || DEFAULT_LANGUAGE_DEPTH, surveyStatus: 'skipped' });
  }

  async function clear() {
    const current = await load();
    profile = await request('/api/reader-profile', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: current.version }),
    });
    return profile;
  }

  return {
    load,
    update,
    skip,
    clear,
    get current() { return profile; },
  };
}
