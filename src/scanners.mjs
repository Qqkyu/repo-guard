const REGEX_PRECEDING_WORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

const URL_SCHEME_RE = /[A-Za-z][A-Za-z0-9+.-]*:$/;

export function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function canStartRegex(prevChar, prevWord, jsx) {
  if (!prevChar) return true;
  if (jsx && (prevChar === '>' || prevChar === '<')) return false;
  if ('([{:;,=!?&|+-*%^~<>'.includes(prevChar)) return true;
  if (prevWord && REGEX_PRECEDING_WORDS.has(prevWord)) return true;
  return false;
}

function tryConsumeRegex(source, start) {
  const len = source.length;
  let i = start + 1;
  let inClass = false;
  while (i < len) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '\\') {
      if (i + 1 >= len || source[i + 1] === '\n' || source[i + 1] === '\r') return -1;
      i += 2;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      i++;
      continue;
    }
    if (ch === ']') {
      inClass = false;
      i++;
      continue;
    }
    if (ch === '/' && !inClass) {
      i++;
      while (i < len && /[a-z]/i.test(source[i])) i++;
      return i;
    }
    i++;
  }
  return -1;
}

export function findJsComments(source, { offset = 0, jsx = false } = {}) {
  const hits = [];
  const len = source.length;
  let i = 0;
  let prevChar = '';
  let prevWord = '';
  const templateBraceStack = [];

  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n');
    i = nl === -1 ? len : nl + 1;
  }

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '\n') break;
        i++;
      }
      if (i < len && source[i] === quote) i++;
      prevChar = quote;
      prevWord = '';
      continue;
    }

    if (ch === '`') {
      i++;
      while (i < len && source[i] !== '`') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          templateBraceStack.push(0);
          i += 2;
          prevChar = '{';
          prevWord = '';
          break;
        }
        i++;
      }
      if (source[i] === '`') {
        i++;
        prevChar = '`';
        prevWord = '';
      }
      continue;
    }

    if (templateBraceStack.length > 0 && ch === '{') {
      templateBraceStack[templateBraceStack.length - 1]++;
      prevChar = '{';
      prevWord = '';
      i++;
      continue;
    }

    if (templateBraceStack.length > 0 && ch === '}') {
      if (templateBraceStack[templateBraceStack.length - 1] === 0) {
        templateBraceStack.pop();
        i++;
        while (i < len && source[i] !== '`') {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === '$' && source[i + 1] === '{') {
            templateBraceStack.push(0);
            i += 2;
            prevChar = '{';
            prevWord = '';
            break;
          }
          i++;
        }
        if (source[i] === '`') {
          i++;
          prevChar = '`';
          prevWord = '';
        }
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1]--;
      prevChar = '}';
      prevWord = '';
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      if (jsx && i > 0 && source[i - 1] === ':') {
        const windowStart = Math.max(0, i - 24);
        if (URL_SCHEME_RE.test(source.slice(windowStart, i))) {
          i += 2;
          prevChar = '/';
          prevWord = '';
          continue;
        }
      }
      const start = i;
      const nl = source.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      hits.push({
        start: offset + start,
        end: offset + end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 2, end),
      });
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      const start = i;
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? len : close + 2;
      hits.push({
        start: offset + start,
        end: offset + end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 2, close === -1 ? len : close),
      });
      i = end;
      continue;
    }

    if (ch === '/' && canStartRegex(prevChar, prevWord, jsx)) {
      const regexEnd = tryConsumeRegex(source, i);
      if (regexEnd !== -1) {
        i = regexEnd;
        prevChar = '/';
        prevWord = '';
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i++;
      prevWord = source.slice(start, i);
      prevChar = source[i - 1];
      continue;
    }

    if (!/\s/.test(ch)) {
      prevChar = ch;
      prevWord = '';
    }
    i++;
  }

  return hits;
}

export function findCssComments(source, { offset = 0, allowLineComments = false } = {}) {
  const hits = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        i++;
      }
      if (i < len) i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      const start = i;
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? len : close + 2;
      hits.push({
        start: offset + start,
        end: offset + end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 2, close === -1 ? len : close),
      });
      i = end;
      continue;
    }

    if (allowLineComments && ch === '/' && next === '/') {
      const windowStart = Math.max(0, i - 24);
      if (i > 0 && source[i - 1] === ':' && URL_SCHEME_RE.test(source.slice(windowStart, i))) {
        i += 2;
        continue;
      }
      const start = i;
      const nl = source.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      hits.push({
        start: offset + start,
        end: offset + end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 2, end),
      });
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    i++;
  }

  return hits;
}

export function findAstroComments(source) {
  const hits = [];
  let bodyStart = 0;

  if (source.startsWith('---\n') || source.startsWith('---\r\n')) {
    const fenceStart = source.indexOf('\n') + 1;
    const match = /\r?\n---(?:\r?\n|$)/.exec(source.slice(fenceStart));
    if (match) {
      const frontmatter = source.slice(fenceStart, fenceStart + match.index);
      for (const hit of findJsComments(frontmatter, { offset: fenceStart, jsx: false })) {
        hits.push({ ...hit, line: lineNumberAt(source, hit.start) });
      }
      bodyStart = fenceStart + match.index + match[0].length;
    }
  }

  const body = source.slice(bodyStart);

  for (const match of body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const openEnd = match[0].indexOf('>') + 1;
    const blockOffset = bodyStart + match.index + openEnd;
    for (const hit of findJsComments(match[1], { offset: blockOffset, jsx: false })) {
      hits.push({ ...hit, line: lineNumberAt(source, hit.start) });
    }
  }

  for (const match of body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const openEnd = match[0].indexOf('>') + 1;
    const blockOffset = bodyStart + match.index + openEnd;
    for (const hit of findCssComments(match[1], { offset: blockOffset })) {
      hits.push({ ...hit, line: lineNumberAt(source, hit.start) });
    }
  }

  for (const match of body.matchAll(/<!--([\s\S]*?)-->/g)) {
    const start = bodyStart + match.index;
    hits.push({
      start,
      end: start + match[0].length,
      line: lineNumberAt(source, start),
      text: match[0],
      body: match[1],
    });
  }

  for (const match of body.matchAll(/\{\s*\/\*([\s\S]*?)\*\/\s*\}/g)) {
    const start = bodyStart + match.index;
    hits.push({
      start,
      end: start + match[0].length,
      line: lineNumberAt(source, start),
      text: match[0],
      body: match[1],
    });
  }

  return hits.sort((a, b) => a.start - b.start);
}

function consumePythonString(source, quotePos, { isFString = false } = {}) {
  const len = source.length;
  const quote = source[quotePos];
  const isTriple = source[quotePos + 1] === quote && source[quotePos + 2] === quote;
  const startBody = quotePos + (isTriple ? 3 : 1);
  let i = startBody;
  let exprDepth = 0;

  while (i < len) {
    const ch = source[i];
    if (isFString && exprDepth > 0) {
      if (ch === "'" || ch === '"') {
        const prefixWindow = source.slice(Math.max(0, i - 3), i);
        const nestedIsF = /(?:^|[^A-Za-z0-9_])(?:[fF]|[rR][fF]|[fF][rR])$/.test(prefixWindow);
        const nested = consumePythonString(source, i, { isFString: nestedIsF });
        i = nested.end;
        continue;
      }
      if (ch === '{') {
        exprDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        exprDepth--;
        i++;
        continue;
      }
      i++;
      continue;
    }

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (isFString && ch === '{') {
      if (source[i + 1] === '{') {
        i += 2;
        continue;
      }
      exprDepth = 1;
      i++;
      continue;
    }

    if (isFString && ch === '}' && source[i + 1] === '}') {
      i += 2;
      continue;
    }

    if (isTriple) {
      if (ch === quote && source[i + 1] === quote && source[i + 2] === quote) {
        return { end: i + 3, body: source.slice(startBody, i) };
      }
    } else {
      if (ch === quote) {
        return { end: i + 1, body: source.slice(startBody, i) };
      }
      if (ch === '\n') {
        return { end: i, body: source.slice(startBody, i) };
      }
    }

    i++;
  }

  return { end: len, body: source.slice(startBody) };
}

function isStandalonePythonStringStmt(source, afterPos) {
  const len = source.length;
  let j = afterPos;
  let lastEnd = afterPos;

  while (j < len) {
    while (j < len && (source[j] === ' ' || source[j] === '\t')) j++;
    if (j < len && source[j] === '\\') {
      if (source[j + 1] === '\n') {
        j += 2;
        continue;
      }
      if (source[j + 1] === '\r' && source[j + 2] === '\n') {
        j += 3;
        continue;
      }
    }
    if (j >= len || source[j] === '\n' || source[j] === '\r' || source[j] === ';' || source[j] === '#') {
      return { standalone: true, end: lastEnd };
    }
    if (source[j] === "'" || source[j] === '"') {
      const nextStr = consumePythonString(source, j);
      j = nextStr.end;
      lastEnd = nextStr.end;
      continue;
    }
    if ((source[j] === 'r' || source[j] === 'R' || source[j] === 'u' || source[j] === 'U') &&
      (source[j + 1] === "'" || source[j + 1] === '"')) {
      const nextStr = consumePythonString(source, j + 1);
      j = nextStr.end;
      lastEnd = nextStr.end;
      continue;
    }
    return { standalone: false, end: afterPos };
  }

  return { standalone: true, end: lastEnd };
}

export function findPythonComments(source, { docstrings = true } = {}) {
  const hits = [];
  const len = source.length;
  let i = 0;
  let parenDepth = 0;
  let inHeader = false;
  let expectDocstring = docstrings ? 'module' : null;
  let prevSigChar = '';
  let usesModuleDoc = false;

  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n');
    i = nl === -1 ? len : nl + 1;
  }

  while (i < len) {
    const ch = source[i];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch === '\\') {
      if (source[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (source[i + 1] === '\r' && source[i + 2] === '\n') {
        i += 3;
        continue;
      }
      expectDocstring = null;
      prevSigChar = ch;
      i++;
      continue;
    }

    if (ch === '#') {
      const start = i;
      const nl = source.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      hits.push({
        start,
        end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 1, end),
        kind: 'comment',
      });
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      const str = consumePythonString(source, i);
      if (docstrings && expectDocstring !== null && parenDepth === 0) {
        const stmt = isStandalonePythonStringStmt(source, str.end);
        if (stmt.standalone) {
          hits.push({
            start,
            end: stmt.end,
            line: lineNumberAt(source, start),
            text: source.slice(start, stmt.end),
            body: str.body,
            kind: 'docstring',
            scope: expectDocstring,
          });
          i = stmt.end;
          expectDocstring = null;
          prevSigChar = ch;
          continue;
        }
      }
      expectDocstring = null;
      prevSigChar = ch;
      i = str.end;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[A-Za-z0-9_]/.test(source[i])) i++;
      const word = source.slice(start, i);

      if (
        (source[i] === "'" || source[i] === '"') &&
        /^(?:[rRuUbBfF]|[rR][bBfF]|[bBfF][rR])$/.test(word)
      ) {
        const str = consumePythonString(source, i, { isFString: /f/i.test(word) });
        if (docstrings && expectDocstring !== null && parenDepth === 0 && /^[ru]$/i.test(word)) {
          const stmt = isStandalonePythonStringStmt(source, str.end);
          if (stmt.standalone) {
            hits.push({
              start,
              end: stmt.end,
              line: lineNumberAt(source, start),
              text: source.slice(start, stmt.end),
              body: str.body,
              kind: 'docstring',
              scope: expectDocstring,
            });
            i = stmt.end;
            expectDocstring = null;
            prevSigChar = source[str.end - 1];
            continue;
          }
        }
        expectDocstring = null;
        prevSigChar = source[str.end - 1];
        i = str.end;
        continue;
      }

      if (word === '__doc__') {
        usesModuleDoc = true;
      }
      expectDocstring = null;
      if ((word === 'def' || word === 'class') && parenDepth === 0 && prevSigChar !== '.') {
        inHeader = true;
      }
      prevSigChar = word[word.length - 1];
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      parenDepth++;
      expectDocstring = null;
      prevSigChar = ch;
      i++;
      continue;
    }

    if (ch === ')' || ch === ']' || ch === '}') {
      if (parenDepth > 0) parenDepth--;
      expectDocstring = null;
      prevSigChar = ch;
      i++;
      continue;
    }

    if (ch === ':') {
      if (inHeader && parenDepth === 0) {
        inHeader = false;
        if (docstrings) expectDocstring = 'block';
      } else {
        expectDocstring = null;
      }
      prevSigChar = ch;
      i++;
      continue;
    }

    expectDocstring = null;
    prevSigChar = ch;
    i++;
  }

  return usesModuleDoc ? hits.filter((hit) => hit.scope !== 'module') : hits;
}

export function findShellComments(source) {
  const hits = [];
  const len = source.length;
  let i = 0;
  let atWordStart = true;

  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n');
    i = nl === -1 ? len : nl + 1;
  }

  while (i < len) {
    const ch = source[i];

    if (ch === '\\') {
      atWordStart = false;
      i += 2;
      continue;
    }

    if (ch === "'") {
      atWordStart = false;
      i++;
      while (i < len && source[i] !== "'") i++;
      if (i < len) i++;
      continue;
    }

    if (ch === '"') {
      atWordStart = false;
      i++;
      while (i < len && source[i] !== '"') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        i++;
      }
      if (i < len) i++;
      continue;
    }

    if (ch === '#' && atWordStart) {
      const start = i;
      const nl = source.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      hits.push({
        start,
        end,
        line: lineNumberAt(source, start),
        text: source.slice(start, end),
        body: source.slice(start + 1, end),
      });
      i = nl === -1 ? len : nl + 1;
      atWordStart = true;
      continue;
    }

    atWordStart = /\s/.test(ch) || ';&|()'.includes(ch);
    i++;
  }

  return hits;
}

export function detectShebangExt(source) {
  if (!source.startsWith('#!')) return null;
  const nl = source.indexOf('\n');
  const firstLine = (nl === -1 ? source : source.slice(0, nl)).replace(/\r$/, '').slice(2).trim();
  if (!firstLine) return null;
  const tokens = firstLine.split(/\s+/);
  let cmd = tokens[0].split('/').pop().toLowerCase();
  if (cmd === 'env') {
    let idx = 1;
    while (idx < tokens.length && (tokens[idx].startsWith('-') || tokens[idx].includes('='))) {
      idx++;
    }
    if (idx >= tokens.length) return null;
    cmd = tokens[idx].split('/').pop().toLowerCase();
  }
  if (/^(?:ba|da|k|z)?sh$/.test(cmd)) return '.sh';
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(cmd)) return '.py';
  if (/^(?:node|nodejs|deno|bun|tsx|ts-node)$/.test(cmd)) return '.js';
  return null;
}

export function findYamlComments(source) {
  const hits = [];
  const len = source.length;
  let pos = 0;
  let lineNum = 1;
  let inSingle = false;
  let inDouble = false;
  let blockParentIndent = null;
  let blockMinIndent = null;

  while (pos <= len) {
    if (pos === len) break;
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = source.slice(pos, lineEnd);
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    let indent = 0;
    while (indent < lineText.length && lineText[indent] === ' ') indent++;

    if (blockParentIndent !== null) {
      if (/^[ \t]*$/.test(lineText)) {
        pos = nl === -1 ? len : nl + 1;
        lineNum++;
        continue;
      }
      const isDocMarker =
        indent === 0 &&
        (lineText === '---' ||
          lineText === '...' ||
          lineText.startsWith('--- ') ||
          lineText.startsWith('... '));
      const staysInBlock =
        !isDocMarker &&
        (blockMinIndent !== null ? indent >= blockMinIndent : indent > blockParentIndent);
      if (staysInBlock) {
        pos = nl === -1 ? len : nl + 1;
        lineNum++;
        continue;
      }
      blockParentIndent = null;
      blockMinIndent = null;
    }

    let commentCol = -1;
    let j = 0;
    while (j < lineText.length) {
      const ch = lineText[j];
      if (inSingle) {
        if (ch === "'") {
          if (lineText[j + 1] === "'") {
            j += 2;
            continue;
          }
          inSingle = false;
        }
        j++;
        continue;
      }
      if (inDouble) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === '"') {
          inDouble = false;
        }
        j++;
        continue;
      }
      if (ch === "'" && (j === 0 || /[\s\[{,:]/.test(lineText[j - 1]))) {
        inSingle = true;
        j++;
        continue;
      }
      if (ch === '"' && (j === 0 || /[\s\[{,:]/.test(lineText[j - 1]))) {
        inDouble = true;
        j++;
        continue;
      }
      if (ch === '#' && (j === 0 || lineText[j - 1] === ' ' || lineText[j - 1] === '\t')) {
        commentCol = j;
        hits.push({
          start: pos + j,
          end: pos + lineText.length,
          line: lineNum,
          text: lineText.slice(j),
          body: lineText.slice(j + 1),
        });
        break;
      }
      j++;
    }

    if (!inSingle && !inDouble) {
      const effective = (commentCol === -1 ? lineText : lineText.slice(0, commentCol)).trimEnd();
      const blockMatch =
        /^(?:[ \t]*(?:-[ \t]+)*|.+?:[ \t]+)[|>]([+-]?[1-9]?|[1-9]?[+-]?)$/.exec(effective);
      if (blockMatch) {
        const indicator = blockMatch[1];
        const digitMatch = /[1-9]/.exec(indicator);
        const isBareRoot = /^[ \t]*[|>]/.test(effective);
        blockParentIndent = isBareRoot ? -1 : indent;
        blockMinIndent = digitMatch ? (isBareRoot ? 0 : indent) + Number(digitMatch[0]) : null;
      }
    }

    pos = nl === -1 ? len : nl + 1;
    lineNum++;
  }

  return hits;
}
