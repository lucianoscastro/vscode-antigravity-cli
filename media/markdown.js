// @ts-check
/**
 * Small markdown renderer for agent replies. Deliberately not a full parser:
 * it covers what the agent actually emits (fences, lists, headings, tables,
 * links, emphasis) and escapes everything else.
 */
(function (global) {
  function escapeHtml(text) {
    return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }

  /** Inline spans, applied to already-escaped text. */
  function inline(text) {
    return text
      .replace(/`([^`\n]+)`/g, (_, code) => `<code>${code}</code>`)
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
      // Links open through the extension host, so keep the href in a data attr.
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
        const safe = /^(https?:|mailto:)/i.test(href) ? href : '';
        return safe
          ? `<a href="#" data-href="${safe}">${label}</a>`
          : `<span class="filelink" data-path="${href}">${label}</span>`;
      });
  }

  function renderTable(rows) {
    const cells = (line) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const head = cells(rows[0]);
    const body = rows.slice(2).map(cells);
    const th = head.map((c) => `<th>${inline(escapeHtml(c))}</th>`).join('');
    const tr = body
      .map((r) => `<tr>${r.map((c) => `<td>${inline(escapeHtml(c))}</td>`).join('')}</tr>`)
      .join('');
    return `<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`;
  }

  function isTableDivider(line) {
    return /^\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-');
  }

  function render(markdown) {
    const lines = String(markdown ?? '').split('\n');
    const out = [];
    let list = null; // 'ul' | 'ol'
    let paragraph = [];

    const flushParagraph = () => {
      if (paragraph.length === 0) return;
      out.push(`<p>${inline(escapeHtml(paragraph.join('\n'))).replace(/\n/g, '<br>')}</p>`);
      paragraph = [];
    };
    const closeList = () => {
      if (list) {
        out.push(`</${list}>`);
        list = null;
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Fenced code: consume until the closing fence.
      const fence = line.match(/^\s*```(\w*)\s*$/);
      if (fence) {
        flushParagraph();
        closeList();
        const lang = fence[1] || '';
        const code = [];
        while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i]);
        out.push(
          `<div class="code-block" data-code="${escapeHtml(code.join('\n'))}">`
          + `<div class="code-head"><span>${escapeHtml(lang)}</span>`
          + `<button class="copy-code" type="button">Copy</button></div>`
          + `<pre><code>${escapeHtml(code.join('\n'))}</code></pre></div>`,
        );
        continue;
      }

      // Table: header row followed by a divider row.
      if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        flushParagraph();
        closeList();
        const rows = [line, lines[i + 1]];
        while (i + 2 < lines.length && lines[i + 2].includes('|')) rows.push(lines[(i += 1) + 1]);
        i += 1;
        out.push(renderTable(rows));
        continue;
      }

      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        flushParagraph();
        closeList();
        const level = heading[1].length + 2; // h1 in a chat bubble is too loud
        out.push(`<h${level}>${inline(escapeHtml(heading[2]))}</h${level}>`);
        continue;
      }

      if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
        flushParagraph();
        closeList();
        out.push('<hr>');
        continue;
      }

      const quote = line.match(/^>\s?(.*)$/);
      if (quote) {
        flushParagraph();
        closeList();
        out.push(`<blockquote>${inline(escapeHtml(quote[1]))}</blockquote>`);
        continue;
      }

      const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
      const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (bullet || numbered) {
        flushParagraph();
        const wanted = bullet ? 'ul' : 'ol';
        if (list !== wanted) {
          closeList();
          out.push(`<${wanted}>`);
          list = wanted;
        }
        out.push(`<li>${inline(escapeHtml((bullet || numbered)[1]))}</li>`);
        continue;
      }

      if (line.trim() === '') {
        flushParagraph();
        closeList();
        continue;
      }

      paragraph.push(line);
    }

    flushParagraph();
    closeList();
    return out.join('');
  }

  global.renderMarkdown = render;
  global.escapeHtml = escapeHtml;
})(window);
