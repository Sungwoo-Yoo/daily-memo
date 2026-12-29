'use strict';
/* global marked, sanitize */
/* exported renderMd, htmlToMd, mdToRich, toggleMdTask, mdToPlain */

marked.use({ gfm: true, breaks: true });

// 마크다운 → 미리보기 HTML (체크박스는 클릭 가능하게, 순서 번호를 붙여 원문과 연결)
function renderMd(md) {
  const html = sanitize(marked.parse(md || ''));
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  let i = 0;
  tpl.content.querySelectorAll('input[type=checkbox]').forEach((c) => {
    c.removeAttribute('disabled');
    c.dataset.task = i++;
    const li = c.closest('li');
    if (li) {
      li.classList.add('task');
      if (c.hasAttribute('checked')) li.classList.add('done');
    }
  });
  tpl.content.querySelectorAll('a[href^="http"]').forEach((a) => a.setAttribute('target', '_blank'));
  return tpl.innerHTML;
}

// 원문에서 n 번째 체크박스를 토글 (코드 블록 안은 제외)
function toggleMdTask(md, n, checked) {
  const lines = md.split('\n');
  let inCode = false;
  let k = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:>\s?)*\s*(```|~~~)/.test(lines[i])) inCode = !inCode;
    if (inCode) continue;
    const m = lines[i].match(/^(\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+\S.*)$/);
    if (m) {
      if (k === n) {
        lines[i] = m[1] + (checked ? 'x' : ' ') + m[3];
        return lines.join('\n');
      }
      k++;
    }
  }
  return md;
}

// 마크다운 → 서식 메모 HTML
function mdToRich(md) {
  const tpl = document.createElement('template');
  tpl.innerHTML = sanitize(marked.parse(md || ''));
  tpl.content.querySelectorAll('li > input[type=checkbox]').forEach((c) => {
    const li = c.parentElement;
    li.dataset.done = c.hasAttribute('checked') ? '1' : '0';
    li.parentElement.classList.add('checklist');
    c.remove();
    if (li.firstChild && li.firstChild.nodeType === 3) li.firstChild.textContent = li.firstChild.textContent.replace(/^\s+/, '');
  });
  tpl.content.querySelectorAll('p').forEach((p) => {
    const d = document.createElement('div');
    d.innerHTML = p.innerHTML;
    p.replaceWith(d);
  });
  return tpl.innerHTML.replace(/\n/g, '');
}

// 서식 메모 HTML → 마크다운 (글꼴/색/크기는 <span style> 로 보존)
function htmlToMd(html) {
  const root = document.createElement('div');
  root.innerHTML = html || '';
  const KEEP = ['color', 'font-size', 'font-family', 'background-color'];

  function inline(node) {
    let out = '';
    for (const n of node.childNodes) out = join(out, n, 0);
    return out;
  }
  // 굵은 글씨 바로 뒤에 기울인 글씨처럼 기호끼리 맞붙으면(**가*****나***) 읽을 수 없다 → 뒤쪽은 태그로 적는다
  let tags = false;
  function join(out, n, depth) {
    let s = conv(n, depth);
    if (!tags && /[*~]$/.test(out) && /^[*~]/.test(s)) {
      tags = true;
      s = conv(n, depth);
      tags = false;
    }
    return out + s;
  }
  const TAG = { '**': 'b', '*': 'i', '~~': 's', u: 'u' };
  const on = new Set(); // 바깥에서 이미 적용한 것 (굵은 글씨 안의 굵은 글씨)
  function wrap(mark, fn) {
    if (on.has(mark)) return fn();
    on.add(mark);
    const inner = fn();
    on.delete(mark);
    const m = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m[2]) return inner;
    // 기호 안쪽 끝이 문장 부호거나 빈 줄이 있으면 마크다운이 알아보지 못한다 ("**“말”**을")
    const t = TAG[mark];
    const core = mark === '~~' ? m[2] : m[2].replace(/^\*+|\*+$/g, ''); // ***굵고 기울임*** 은 괜찮다
    if (mark === 'u' || tags || /^[^\p{L}\p{N}]|[^\p{L}\p{N}]$|\n\s*\n/u.test(core)) return `${m[1]}<${t}>${m[2]}</${t}>${m[3]}`;
    return m[1] + mark + m[2] + mark + m[3];
  }
  function table(node) {
    const rows = [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => inline(c).trim().replace(/\|/g, '\\|').replace(/\s*\n+\s*/g, '<br>')));
    const n = Math.max(0, ...rows.map((r) => r.length));
    if (!n) return '';
    const line = (r) => `| ${Array.from({ length: n }, (_, i) => r[i] || '').join(' | ')} |`;
    return ['\n', line(rows[0]), `|${' --- |'.repeat(n)}`, ...rows.slice(1).map(line), '\n'].join('\n');
  }
  function list(node, depth) {
    let out = '';
    let i = 1;
    const ordered = node.tagName === 'OL';
    const check = node.classList.contains('checklist');
    for (const li of node.children) {
      if (li.tagName !== 'LI') continue;
      let marker = ordered ? `${i++}. ` : '- ';
      if (check) marker = `- [${li.dataset.done === '1' ? 'x' : ' '}] `;
      let text = '';
      let sub = '';
      for (const c of li.childNodes) {
        if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')) sub += list(c, depth + 1);
        else text = join(text, c, depth);
      }
      out += '  '.repeat(depth) + marker + text.replace(/\n+$/, '').replace(/\n/g, '\n' + '  '.repeat(depth + 1)) + '\n' + sub;
    }
    return out;
  }
  function conv(n, depth) {
    if (n.nodeType === 3) return n.textContent.replace(/\u00a0/g, ' ').replace(/<(?=[a-z/!?])/gi, '\\<'); // 글로 쓴 <태그> 가 진짜 태그가 되지 않게
    if (n.nodeType !== 1) return '';
    const t = n.tagName;
    switch (t) {
      case 'BR':
        return '\n';
      case 'B':
      case 'STRONG':
        return wrap('**', () => inline(n));
      case 'I':
      case 'EM':
        return wrap('*', () => inline(n));
      case 'S':
      case 'STRIKE':
      case 'DEL':
        return wrap('~~', () => inline(n));
      case 'U':
        return wrap('u', () => inline(n));
      case 'MARK':
        return `<mark>${inline(n)}</mark>`;
      case 'CODE':
        return '`' + n.textContent + '`';
      case 'A':
        return `[${inline(n)}](${n.getAttribute('href') || ''})`;
      case 'IMG':
        return `![](${n.getAttribute('src') || ''})`;
      case 'HR':
        return '\n\n---\n\n';
      case 'UL':
      case 'OL':
        return '\n' + list(n, depth) + '\n';
      case 'PRE':
        return '\n```\n' + n.textContent.replace(/\n$/, '') + '\n```\n';
      case 'TABLE':
        return table(n);
      case 'BLOCKQUOTE':
        return '\n' + inline(n).trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      case 'H1':
      case 'H2':
      case 'H3':
      case 'H4':
      case 'H5':
      case 'H6':
        return '\n' + '#'.repeat(Number(t[1])) + ' ' + inline(n).trim() + '\n\n';
      case 'DIV':
      case 'P': {
        const s = inline(n);
        return (s === '' || s === '\n' ? '' : s.replace(/\n$/, '')) + '\n';
      }
      case 'SPAN':
      case 'FONT': {
        const styles = [];
        for (const k of KEEP) if (n.style.getPropertyValue(k)) styles.push(`${k}: ${n.style.getPropertyValue(k).replace(/"/g, "'")}`);
        if (t === 'FONT' && n.getAttribute('color')) styles.push(`color: ${n.getAttribute('color')}`);
        const span = () => {
          const inner = inline(n);
          return styles.length && inner.trim() ? `<span style="${styles.join('; ')}">${inner}</span>` : inner;
        };
        // 도구 모음의 굵게 · 기울임 · 밑줄 · 취소선은 태그가 아니라 span 의 모양으로 들어 있다
        const line = n.style.textDecorationLine || n.style.textDecoration;
        const marks = [
          /^(bold|bolder|[6-9]00)$/.test(n.style.fontWeight) && !n.closest('h1, h2, h3, h4, h5, h6') && '**',
          n.style.fontStyle === 'italic' && '*',
          /line-through/.test(line) && '~~',
          /underline/.test(line) && 'u',
        ].filter(Boolean);
        return marks.reduceRight((fn, m) => () => wrap(m, fn), span)();
      }
      default:
        return inline(n);
    }
  }
  // 최상위의 맨 앞 텍스트 뒤에 오는 div 는 줄바꿈이 필요
  let out = '';
  for (const n of root.childNodes) {
    const s = join(out, n, 0).slice(out.length);
    if (n.nodeType === 1 && (n.tagName === 'DIV' || n.tagName === 'P') && out && !out.endsWith('\n')) out += '\n';
    out += s;
  }
  return out.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '') + '\n';
}

function mdToPlain(md) {
  const d = document.createElement('div');
  d.innerHTML = sanitize(marked.parse(md || ''));
  return d.textContent;
}
