import MarkdownIt from './vendor/markdown-it/markdown-it.js';

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
const webProtocols = new Set(['https:', 'http:', 'mailto:']);
markdown.validateLink = raw => webProtocols.has(URL.parse(raw)?.protocol);

const externalLinkAttributes = 'target="_blank" rel="noopener noreferrer"';
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const label = markdown.utils.escapeHtml(renderer.renderInlineAsText(token.children, options, env) || '图片');
  const nearestLink = tokens.slice(0, index).findLast(({ type }) => type === 'link_open' || type === 'link_close');
  if (nearestLink?.type === 'link_open') return label;
  const url = markdown.utils.escapeHtml(token.attrGet('src'));
  return `<a href="${url}" ${externalLinkAttributes}>${label}</a>`;
};
markdown.renderer.rules.table_open = () => '<div class="fish-markdown-table"><table>\n';
markdown.renderer.rules.table_close = () => '</table></div>\n';

markdown.core.ruler.after('inline', 'readonly_tasks', state => {
  for (let index = 2; index < state.tokens.length; index++) {
    const token = state.tokens[index];
    const item = state.tokens[index - 2];
    if (token.type !== 'inline' || state.tokens[index - 1].type !== 'paragraph_open' || item.type !== 'list_item_open') continue;
    const marker = /^\[([ xX])\][ \t]+/.exec(token.content);
    const first = token.children[0];
    if (!marker || first?.type !== 'text' || !first.content.startsWith(marker[0])) continue;
    item.attrJoin('class', 'fish-markdown-task');
    const checkbox = new state.Token('task_checkbox', 'input', 0);
    checkbox.meta = { checked: marker[1] !== ' ' };
    first.content = first.content.slice(marker[0].length);
    token.children.unshift(checkbox);
  }
});
markdown.renderer.rules.task_checkbox = (tokens, index) => {
  const checked = tokens[index].meta.checked;
  return `<input type="checkbox" aria-label="${checked ? '已完成' : '未完成'}" disabled${checked ? ' checked' : ''}> `;
};

export function renderChatMarkdown(text) {
  return markdown.render(text);
}
