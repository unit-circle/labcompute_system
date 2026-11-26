const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

export function renderEditor({projectName, path, name, content, isNew, appearance = ''}) {
  const directory = (Array.isArray(path) ? path.join('/') : path) || projectName;
  return `<main id="main" class="editor-page" tabindex="-1" aria-labelledby="editor-title">
    <header class="editor-header">
      <button type="button" class="btn editor-back" data-act="editorback">
        <span aria-hidden="true">←</span><span>返回文件列表</span>
      </button>
      <h1 id="editor-title">代码编辑器</h1>
      <div class="editor-tools">${appearance}
        <button type="button" class="btn primary editor-save" data-act="editorsave" aria-keyshortcuts="Control+S Meta+S">
          <span>保存</span><kbd aria-hidden="true" translate="no">Ctrl S</kbd>
        </button>
      </div>
    </header>
    <div class="editor-location">
      <label class="editor-filename"><span>文件名</span>
        <input name="editorname" maxlength="64" value="${escape(name)}" placeholder="输入文件名" autocomplete="off" spellcheck="false">
      </label>
      <span class="editor-directory" translate="no" title="${escape(directory)}">${escape(directory)}</span>
    </div>
    <p class="editor-error" data-editor-error role="alert" tabindex="-1"></p>
    <div class="editor-document">
      <div class="editor-gutter" aria-hidden="true"><pre data-line-numbers></pre></div>
      <label for="editor-code" class="editor-sr-only">代码内容</label>
      <textarea id="editor-code" name="editorcode" spellcheck="false" autocapitalize="off" autocorrect="off" autocomplete="off" wrap="off">
${escape(content)}</textarea>
    </div>
    <footer class="editor-footer">
      <span class="editor-state" data-editor-status role="status">${isNew ? '未保存' : '已保存'}</span>
      <span data-editor-mode translate="no"></span>
      <span class="editor-position"><span>行</span> <b data-line>1</b><span>列</span> <b data-column>1</b></span>
    </footer>
  </main>`;
}

const modes = {
  py:'Python', pyw:'Python', ipynb:'Jupyter · JSON', js:'JavaScript', mjs:'JavaScript', cjs:'JavaScript',
  ts:'TypeScript', html:'HTML', css:'CSS', json:'JSON', md:'Markdown', yaml:'YAML', yml:'YAML',
  sh:'Shell', bash:'Bash', c:'C', cpp:'C++', hpp:'C++', cu:'CUDA'
};

function lineOffsets(text) {
  const offsets = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) offsets.push(i + 1);
  return offsets;
}

function caretLine(offsets, caret) {
  let low = 0, high = offsets.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= caret) low = mid;
    else high = mid;
  }
  return low;
}

export function syncEditor(view) {
  if (!view || view.dataset.editorBound) return;
  view.dataset.editorBound = 'true';
  const code = view.querySelector('[name=editorcode]');
  const name = view.querySelector('[name=editorname]');
  const numbers = view.querySelector('[data-line-numbers]');
  const line = view.querySelector('[data-line]');
  const column = view.querySelector('[data-column]');
  const mode = view.querySelector('[data-editor-mode]');
  let offsets = lineOffsets(code.value), previousRange = '';

  function syncGutter() {
    const style = getComputedStyle(code);
    const height = parseFloat(style.lineHeight);
    if (!height) return;
    const first = Math.floor(code.scrollTop / height);
    // Overscan also covers viewport growth while the caret is stationary.
    const count = Math.max(130, Math.ceil(code.clientHeight / height) + 2);
    const end = Math.min(offsets.length, first + count);
    const range = first + '/' + end;
    if (range !== previousRange) {
      numbers.textContent = Array.from({length: Math.max(0, end - first)}, (_, i) => first + i + 1).join('\n');
      previousRange = range;
    }
    numbers.style.transform = 'translateY(' + (first * height - code.scrollTop) + 'px)';
    view.style.setProperty('--editor-gutter-digits', String(offsets.length).length + 'ch');
  }

  function syncCaret() {
    const caret = code.selectionDirection === 'backward' ? code.selectionStart : code.selectionEnd;
    const row = caretLine(offsets, caret);
    line.textContent = row + 1;
    column.textContent = Array.from(code.value.slice(offsets[row], caret)).length + 1;
  }

  function syncMode() {
    const extension = name.value.match(/\.([a-z0-9]{1,12})$/i)?.[1].toLowerCase();
    mode.textContent = Object.hasOwn(modes, extension) ? modes[extension] : extension?.toUpperCase() ?? '';
  }

  code.addEventListener('input', () => { offsets = lineOffsets(code.value); syncGutter(); syncCaret(); });
  code.addEventListener('scroll', syncGutter, {passive: true});
  code.addEventListener('selectionchange', syncCaret);
  name.addEventListener('input', syncMode);
  syncMode();
  syncGutter();
  syncCaret();
}
