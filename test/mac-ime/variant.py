# src/app.js 의 bindImeClickReset 를 시험할 방식으로 바꾼다:  python3 variant.py old|A|B
import re, sys, subprocess
v = sys.argv[1]
p = 'src/app.js'
s = open(p, encoding='utf8').read()
start = s.index('function bindImeClickReset() {')
end = s.index('\nfunction bindEvents() {')
OLD = s[start:end]
EDITABLE = "  const editable = (n) => n && (n.isContentEditable || n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && /^(text|search|)$/.test(n.type)));\n"
TARGET = "    const t = e.target.closest && e.target.closest('[contenteditable=\"true\"], textarea, input');\n    if (!t || !editable(t)) return;\n"
A = ("function bindImeClickReset() {\n" + EDITABLE +
     "  document.addEventListener('mousedown', (e) => {\n"
     "    if (e.button !== 0 || e.shiftKey) return;\n" + TARGET +
     "    const a = document.activeElement;\n"
     "    if (editable(a)) a.blur();\n"
     "    else { t.focus({ preventScroll: true }); t.blur(); }\n"
     "  }, true);\n}\n")
B = ("function bindImeClickReset() {\n" + EDITABLE +
     "  document.addEventListener('mouseup', (e) => {\n"
     "    if (e.button !== 0 || e.shiftKey) return;\n" + TARGET +
     "    setTimeout(() => {\n"
     "      if (document.activeElement !== t) return;\n"
     "      const sel = window.getSelection();\n"
     "      const r = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;\n"
     "      const ta = t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' ? [t.selectionStart, t.selectionEnd] : null;\n"
     "      t.blur();\n"
     "      t.focus({ preventScroll: true });\n"
     "      if (ta) t.setSelectionRange(ta[0], ta[1]);\n"
     "      else if (r) { sel.removeAllRanges(); sel.addRange(r); }\n"
     "    }, 0);\n"
     "  }, true);\n}\n")
if v == 'old':
    old_src = subprocess.check_output(['git', 'show', 'origin/release/1.1:src/app.js']).decode('utf8')
    os_, oe = old_src.index('function bindImeClickReset() {'), old_src.index('\nfunction bindEvents() {')
    new = old_src[os_:oe]
else:
    new = {'A': A, 'B': B}[v]
s = s[:start] + new + s[end:]
open(p, 'w', encoding='utf8').write(s)
print('variant', v)
