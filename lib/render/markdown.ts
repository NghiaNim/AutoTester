import katex from "katex";
import { Marked } from "marked";

export const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Markdown from a model: raw HTML is shown as text and pictures as their alt text, so nothing runs or loads. */
const markdown = new Marked({ async: false, gfm: true });
markdown.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
  },
});

/** For pages a browser runs (the learn app): links are shown as their text too, so no model-written URL can be followed or run. */
const webMarkdown = new Marked({ async: false, gfm: true });
webMarkdown.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
    link(token) {
      return this.parser.parseInline(token.tokens);
    },
  },
});

const MATH = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;

/** Markdown with LaTeX between `$…$` (inline) or `$$…$$` (display), rendered by KaTeX. */
export function renderMarkdown(source: string, inline = false): string {
  return render(markdown, source, inline);
}

/** renderMarkdown for a live web page: the same, with links reduced to their text. */
export function renderMarkdownForWeb(source: string, inline = false): string {
  return render(webMarkdown, source, inline);
}

function render(parser: Marked, source: string, inline: boolean): string {
  const math: string[] = [];
  const protectedSource = source.replace(MATH, (_match, display: string | undefined, inlineTex: string | undefined) => {
    math.push(katex.renderToString(display ?? inlineTex ?? "", { displayMode: display !== undefined, throwOnError: false, output: "html" }));
    return `MTSMATH${math.length - 1}X`;
  });
  const html = inline ? (parser.parseInline(protectedSource) as string) : (parser.parse(protectedSource) as string);
  return html.replace(/MTSMATH(\d+)X/g, (_m, i: string) => math[Number(i)] ?? "");
}
