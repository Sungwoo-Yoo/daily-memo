# 시작할 때 편집기에 포커스를 주는 방식을 바꿔 본다:  python3 startup.py keep|nofocus|onfocus|delay
import sys
v = sys.argv[1]
p = 'src/app.js'
s = open(p, encoding='utf8').read()
old = "  if (!document.body.classList.contains('locked')) focusEditor();\n})();"
assert old in s
new = {
    'keep': old,
    'nofocus': "})();",
    'onfocus': ("  if (!document.body.classList.contains('locked')) {\n"
                "    if (document.hasFocus()) focusEditor();\n"
                "    else window.addEventListener('focus', () => setTimeout(focusEditor, 50), { once: true });\n"
                "  }\n})();"),
    'delay': "  if (!document.body.classList.contains('locked')) setTimeout(focusEditor, 1500);\n})();",
}[v]
s = s.replace(old, new)
open(p, 'w', encoding='utf8').write(s)
print('startup', v)
