// Minimal, safe Markdown for answers: fenced code, bullets, inline code, bold, paragraphs.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const BULLET = /^\s*[-*•]\s+/;

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ESCAPES[c]);
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

export function renderMarkdown(text) {
  let html = '';
  let inCode = false;
  let inList = false;
  let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length) { html += '<p>' + inline(paragraph.join(' ')) + '</p>'; paragraph = []; }
  };
  const closeList = () => {
    if (inList) { html += '</ul>'; inList = false; }
  };

  for (const line of text.split('\n')) {
    if (/^```/.test(line.trim())) {
      if (inCode) { html += '</code></pre>'; inCode = false; }
      else { flushParagraph(); closeList(); html += '<pre><code>'; inCode = true; }
      continue;
    }
    if (inCode) { html += escapeHtml(line) + '\n'; continue; }
    if (BULLET.test(line)) {
      flushParagraph();
      if (!inList) { html += '<ul>'; inList = true; }
      // One wrapper, so a bold word stays in the line instead of becoming its own flex column.
      html += '<li><span>' + inline(line.replace(BULLET, '')) + '</span></li>';
      continue;
    }
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    closeList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  closeList();
  if (inCode) html += '</code></pre>';
  return html;
}
