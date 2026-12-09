import MarkdownIt from 'markdown-it';

const card = new MarkdownIt({ html: false, breaks: true });
card.renderer.rules.link_open = () => '<span class="note-link">';
card.renderer.rules.link_close = () => '</span>';
card.renderer.rules.image = (tokens, i, options, env, renderer) =>
  card.utils.escapeHtml(renderer.renderInlineAsText(tokens[i].children ?? [], options, env));

// Allow only the inline rules that can produce the four supported formats. In particular,
// parsing links/images and stripping their tags would also strip their source delimiters.
const group = new MarkdownIt('zero', { html: false }).enable(['emphasis', 'strikethrough', 'backticks']);

export const renderNoteMarkdown = (text: string) => card.render(text);
export const renderGroupMarkdown = (text: string) => group.renderInline(text);
