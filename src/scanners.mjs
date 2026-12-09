import { createHash } from 'node:crypto';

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

function consumeShellAnsiCQuote(source, start) {
  const len = source.length;
  let i = start + 2;
  while (i < len && source[i] !== "'") {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    i++;
  }
  return i < len ? i + 1 : len;
}

function consumeShellSingleQuote(source, start) {
  const len = source.length;
  let i = start + 1;
  while (i < len && source[i] !== "'") i++;
  return i < len ? i + 1 : len;
}

function consumeShellParamExpansion(source, start, hits, { inDoubleQuote = false } = {}) {
  const len = source.length;
  let i = start;
  while (i < len) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '}') {
      return i + 1;
    }
    if (!inDoubleQuote && ch === '$' && source[i + 1] === "'") {
      i = consumeShellAnsiCQuote(source, i);
      continue;
    }
    if (!inDoubleQuote && ch === "'") {
      i = consumeShellSingleQuote(source, i);
      continue;
    }
    if (ch === '"') {
      i = consumeShellDoubleQuote(source, i, hits);
      continue;
    }
    if (ch === '$' && source[i + 1] === '(') {
      i = scanShellCommands(source, i + 2, true, hits);
      continue;
    }
    if (ch === '$' && source[i + 1] === '{') {
      i = consumeShellParamExpansion(source, i + 2, hits, { inDoubleQuote });
      continue;
    }
    i++;
  }
  return len;
}

function consumeShellDoubleQuote(source, start, hits) {
  const len = source.length;
  let i = start + 1;
  while (i < len) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    if (ch === '$' && source[i + 1] === '(') {
      i = scanShellCommands(source, i + 2, true, hits);
      continue;
    }
    if (ch === '$' && source[i + 1] === '{') {
      i = consumeShellParamExpansion(source, i + 2, hits, { inDoubleQuote: true });
      continue;
    }
    i++;
  }
  return len;
}

function scanShellCommands(source, start, stopOnCloseParen, hits) {
  const len = source.length;
  let i = start;
  let atWordStart = true;
  let parenDepth = 0;

  while (i < len) {
    const ch = source[i];

    if (stopOnCloseParen && ch === ')') {
      if (parenDepth === 0) return i + 1;
      parenDepth--;
      atWordStart = true;
      i++;
      continue;
    }

    if (stopOnCloseParen && ch === '(') {
      parenDepth++;
      atWordStart = true;
      i++;
      continue;
    }

    if (ch === '\\') {
      atWordStart = false;
      i += 2;
      continue;
    }

    if (ch === '$' && source[i + 1] === "'") {
      atWordStart = false;
      i = consumeShellAnsiCQuote(source, i);
      continue;
    }

    if (ch === "'") {
      atWordStart = false;
      i = consumeShellSingleQuote(source, i);
      continue;
    }

    if (ch === '"') {
      atWordStart = false;
      i = consumeShellDoubleQuote(source, i, hits);
      continue;
    }

    if (ch === '$' && source[i + 1] === '(') {
      atWordStart = false;
      i = scanShellCommands(source, i + 2, true, hits);
      continue;
    }

    if (ch === '$' && source[i + 1] === '{') {
      atWordStart = false;
      i = consumeShellParamExpansion(source, i + 2, hits, { inDoubleQuote: false });
      continue;
    }

    if (ch === '#' && atWordStart) {
      const commentStart = i;
      const nl = source.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      hits.push({
        start: commentStart,
        end,
        line: lineNumberAt(source, commentStart),
        text: source.slice(commentStart, end),
        body: source.slice(commentStart + 1, end),
      });
      i = nl === -1 ? len : nl + 1;
      atWordStart = true;
      continue;
    }

    atWordStart = /\s/.test(ch) || ';&|()'.includes(ch);
    i++;
  }

  return len;
}

export function findShellComments(source) {
  const hits = [];
  let start = 0;

  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n');
    start = nl === -1 ? source.length : nl + 1;
  }

  scanShellCommands(source, start, false, hits);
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

const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

function unescapeMarkdownPunct(str) {
  return str.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
}

function stripBlockquotePrefix(line) {
  let i = 0;
  let depth = 0;
  while (i < line.length) {
    let spaces = 0;
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
      spaces++;
      i++;
    }
    if (i < line.length && line[i] === '>') {
      depth++;
      i++;
      if (i < line.length && line[i] === ' ') i++;
      continue;
    }
    i -= spaces;
    break;
  }
  return { depth, rest: line.slice(i), offset: i };
}

function skipInlineWs(source, pos) {
  const len = source.length;
  let j = pos;
  let newlines = 0;
  while (j < len) {
    const ch = source[j];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      j++;
      continue;
    }
    if (ch === '\n') {
      newlines++;
      if (newlines > 1) return -1;
      j++;
      continue;
    }
    break;
  }
  return j;
}

function consumeLinkTitle(source, pos) {
  const len = source.length;
  const open = source[pos];
  const close = open === '(' ? ')' : open;
  let j = pos + 1;
  let seenNewline = false;
  while (j < len) {
    const ch = source[j];
    if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
      j += 2;
      continue;
    }
    if (ch === '\n') {
      if (seenNewline) return -1;
      seenNewline = true;
      j++;
      let k = j;
      while (k < len && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r')) k++;
      if (k < len && source[k] === '\n') return -1;
      continue;
    }
    if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      seenNewline = false;
    }
    if (open === '(' && ch === '(') return -1;
    if (ch === close) return j + 1;
    j++;
  }
  return -1;
}

function parseInlineDestination(source, start) {
  const len = source.length;
  let j = skipInlineWs(source, start);
  if (j === -1 || j >= len) return null;
  if (source[j] === ')') {
    return { target: '', destStart: j, endIndex: j + 1 };
  }

  const destStart = j;
  let target = '';
  if (source[j] === '<') {
    j++;
    const innerStart = j;
    while (j < len) {
      const ch = source[j];
      if (ch === '\n' || ch === '\r' || ch === '<') return null;
      if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
        j += 2;
        continue;
      }
      if (ch === '>') break;
      j++;
    }
    if (j >= len || source[j] !== '>') return null;
    target = unescapeMarkdownPunct(source.slice(innerStart, j));
    j++;
  } else {
    let parenDepth = 0;
    while (j < len) {
      const ch = source[j];
      if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
        j += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth++;
        j++;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth--;
        j++;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break;
      j++;
    }
    if (parenDepth !== 0) return null;
    target = unescapeMarkdownPunct(source.slice(destStart, j));
  }

  const afterDest = j;
  j = skipInlineWs(source, j);
  if (j === -1 || j >= len) return null;
  if (source[j] === ')') {
    return { target, destStart, endIndex: j + 1 };
  }

  if (j === afterDest) return null;
  if (source[j] !== '"' && source[j] !== "'" && source[j] !== '(') return null;
  j = consumeLinkTitle(source, j);
  if (j === -1) return null;
  j = skipInlineWs(source, j);
  if (j === -1 || j >= len || source[j] !== ')') return null;
  return { target, destStart, endIndex: j + 1 };
}

function parseReferenceDefinition(source, start) {
  const len = source.length;
  let j = start;
  let spaces = 0;
  while (j < len && source[j] === ' ' && spaces < 3) {
    spaces++;
    j++;
  }
  if (j >= len || source[j] !== '[') return null;
  j++;
  if (j < len && source[j] === '^') return null;

  let hasNonWs = false;
  while (j < len) {
    const ch = source[j];
    if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
      hasNonWs = true;
      j += 2;
      continue;
    }
    if (ch === '[') return null;
    if (ch === ']') break;
    if (ch === '\n') {
      let k = j + 1;
      while (k < len && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r')) k++;
      if (k < len && source[k] === '\n') return null;
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      hasNonWs = true;
    }
    j++;
  }
  if (!hasNonWs || j >= len || source[j] !== ']' || source[j + 1] !== ':') return null;
  j += 2;

  while (j < len && (source[j] === ' ' || source[j] === '\t')) j++;
  if (j < len && (source[j] === '\r' || source[j] === '\n')) {
    if (source[j] === '\r' && source[j + 1] === '\n') j += 2;
    else j++;
    while (j < len && (source[j] === ' ' || source[j] === '\t')) j++;
  }
  if (j >= len || source[j] === '\n' || source[j] === '\r') return null;

  const destStart = j;
  let target = '';
  if (source[j] === '<') {
    j++;
    const innerStart = j;
    while (j < len) {
      const ch = source[j];
      if (ch === '\n' || ch === '\r' || ch === '<') return null;
      if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
        j += 2;
        continue;
      }
      if (ch === '>') break;
      j++;
    }
    if (j >= len || source[j] !== '>') return null;
    target = unescapeMarkdownPunct(source.slice(innerStart, j));
    j++;
  } else {
    while (j < len) {
      const ch = source[j];
      if (ch === '\\' && j + 1 < len && ASCII_PUNCT_RE.test(source[j + 1])) {
        j += 2;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break;
      j++;
    }
    target = unescapeMarkdownPunct(source.slice(destStart, j));
  }

  if (!target) return null;

  const afterDest = j;
  while (j < len && (source[j] === ' ' || source[j] === '\t')) j++;
  if (j >= len || source[j] === '\n' || source[j] === '\r') {
    const endIndex =
      j < len && source[j] === '\r' && source[j + 1] === '\n'
        ? j + 2
        : j < len && (source[j] === '\n' || source[j] === '\r')
          ? j + 1
          : len;
    return { target, destStart, endIndex };
  }

  if (j === afterDest) return null;
  if (source[j] !== '"' && source[j] !== "'" && source[j] !== '(') return null;
  j = consumeLinkTitle(source, j);
  if (j === -1) return null;
  while (j < len && (source[j] === ' ' || source[j] === '\t')) j++;
  if (j < len && source[j] !== '\n' && source[j] !== '\r') return null;
  const endIndex =
    j < len && source[j] === '\r' && source[j + 1] === '\n'
      ? j + 2
      : j < len && (source[j] === '\n' || source[j] === '\r')
        ? j + 1
        : len;
  return { target, destStart, endIndex };
}

function findClosingCodeSpan(source, start, tickCount) {
  const len = source.length;
  let j = start;
  while (j < len) {
    if (source[j] === '\n') {
      let k = j + 1;
      while (k < len && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r')) k++;
      if (k < len && source[k] === '\n') return -1;
      j++;
      continue;
    }
    if (source[j] === '`') {
      let count = 0;
      while (j + count < len && source[j + count] === '`') count++;
      if (count === tickCount) return j + count;
      j += count;
      continue;
    }
    j++;
  }
  return -1;
}

export function findMarkdownLinks(source) {
  const hits = [];
  const len = source.length;
  let i = 0;

  if (source.startsWith('---\n') || source.startsWith('---\r\n')) {
    const fmStart = source.indexOf('\n') + 1;
    const fmClose = /\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(source.slice(fmStart));
    if (fmClose) {
      i = fmStart + fmClose.index + fmClose[0].length;
    }
  }

  let atLineStart = true;
  let fence = null;
  const bracketStack = [];

  while (i < len) {
    if (atLineStart) {
      const nl = source.indexOf('\n', i);
      const lineEnd = nl === -1 ? len : nl;
      const rawLine = source.slice(i, lineEnd);
      const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const bq = stripBlockquotePrefix(lineText);

      if (fence !== null) {
        if (bq.depth >= fence.quoteDepth) {
          const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(bq.rest);
          if (
            closeMatch &&
            closeMatch[1][0] === fence.char &&
            closeMatch[1].length >= fence.length
          ) {
            fence = null;
          }
          i = nl === -1 ? len : nl + 1;
          continue;
        }
        fence = null;
      }

      const openMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(bq.rest);
      if (openMatch && (openMatch[1][0] !== '`' || !openMatch[2].includes('`'))) {
        fence = {
          char: openMatch[1][0],
          length: openMatch[1].length,
          quoteDepth: bq.depth,
        };
        bracketStack.length = 0;
        i = nl === -1 ? len : nl + 1;
        continue;
      }

      if (/^[ \t]*$/.test(bq.rest)) {
        bracketStack.length = 0;
        i = nl === -1 ? len : nl + 1;
        continue;
      }

      const refDef = parseReferenceDefinition(source, i + bq.offset);
      if (refDef) {
        hits.push({
          target: refDef.target,
          line: lineNumberAt(source, refDef.destStart),
          kind: 'reference',
        });
        bracketStack.length = 0;
        i = refDef.endIndex;
        atLineStart = true;
        continue;
      }

      i += bq.offset;
      atLineStart = false;
      continue;
    }

    const ch = source[i];

    if (ch === '\n') {
      i++;
      atLineStart = true;
      continue;
    }

    if (ch === '\\' && i + 1 < len && source[i + 1] !== '\n' && source[i + 1] !== '\r') {
      i += 2;
      continue;
    }

    if (ch === '<' && source.startsWith('<!--', i)) {
      const close = source.indexOf('-->', i + 4);
      if (close !== -1) {
        i = close + 3;
      } else {
        i += 4;
      }
      continue;
    }

    if (ch === '`') {
      let tickCount = 0;
      while (i + tickCount < len && source[i + tickCount] === '`') tickCount++;
      const spanEnd = findClosingCodeSpan(source, i + tickCount, tickCount);
      if (spanEnd !== -1) {
        i = spanEnd;
      } else {
        i += tickCount;
      }
      continue;
    }

    if (ch === '[') {
      bracketStack.push(i);
      i++;
      continue;
    }

    if (ch === ']') {
      if (bracketStack.length > 0) {
        bracketStack.pop();
        if (source[i + 1] === '(') {
          const parsed = parseInlineDestination(source, i + 2);
          if (parsed) {
            if (parsed.target) {
              hits.push({
                target: parsed.target,
                line: lineNumberAt(source, parsed.destStart),
                kind: 'inline',
              });
            }
            i = parsed.endIndex;
            continue;
          }
        }
      }
      i++;
      continue;
    }

    i++;
  }

  return hits;
}

function blankYamlComments(source) {
  let out = source;
  for (const hit of findYamlComments(source).reverse()) {
    out = out.slice(0, hit.start) + ' '.repeat(hit.end - hit.start) + out.slice(hit.end);
  }
  return out;
}

function toYamlLines(source) {
  const lines = [];
  blankYamlComments(source)
    .split('\n')
    .forEach((raw, index) => {
      const text = raw.replace(/\r$/, '').trimEnd();
      const content = text.trimStart();
      if (!content) return;
      lines.push({ indent: text.length - content.length, content, line: index + 1 });
    });
  return lines;
}

function yamlChildren(lines, start, parentIndent) {
  const out = [];
  let sequenceAtParent = null;
  for (let i = start; i < lines.length; i++) {
    const current = lines[i];
    if (current.indent > parentIndent) {
      out.push(current);
      continue;
    }
    if (current.indent === parentIndent && /^-(?:\s|$)/.test(current.content)) {
      if (sequenceAtParent === null) sequenceAtParent = out.length === 0;
      if (sequenceAtParent) {
        out.push(current);
        continue;
      }
    }
    break;
  }
  return out;
}

function yamlScalar(value) {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(trimmed);
  return quoted ? quoted[2] : trimmed;
}

const YAML_KEY_RE = /^(["']?)([^"':\s][^"':]*?)\1\s*:(?:\s+(.*)|$)/;

function yamlEntries(children) {
  if (children.length === 0) return [];
  const level = children[0].indent;
  const entries = [];
  children.forEach((child, index) => {
    if (child.indent !== level) return;
    const match = YAML_KEY_RE.exec(child.content);
    if (!match) return;
    entries.push({ key: match[2], line: child.line, rest: match[3] ?? '', index });
  });
  return entries;
}

function yamlValue(rest, children) {
  const inline = rest.trim();
  if (inline.startsWith('{')) return { kind: 'unreadable' };
  if (inline.startsWith('[')) {
    const items = inline
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map(yamlScalar)
      .filter(Boolean);
    return { kind: 'list', items: items.map((value) => ({ value })) };
  }
  if (inline && !/^(?:null|~)$/.test(inline)) return { kind: 'scalar', value: yamlScalar(inline) };
  if (children.length === 0) return { kind: 'null' };
  if (/^-(?:\s|$)/.test(children[0].content)) {
    const level = children[0].indent;
    const items = children
      .filter((child) => child.indent === level && /^-(?:\s|$)/.test(child.content))
      .map((child) => ({ value: yamlScalar(child.content.slice(1)), line: child.line }));
    return { kind: 'list', items };
  }
  return { kind: 'map', children };
}

function entryValue(entry, children) {
  return yamlValue(entry.rest, yamlChildren(children, entry.index + 1, children[entry.index].indent));
}

function listValues(value) {
  if (value.kind === 'scalar') return [value.value];
  if (value.kind === 'list') return value.items.map((item) => item.value);
  return [];
}

function pushFilters(value) {
  if (value.kind === 'unreadable') return { unreadable: true };
  if (value.kind !== 'map') return { branches: null, branchesIgnore: false, tagsOnly: false };
  const filters = { branches: null, branchesIgnore: false, tagsOnly: false };
  for (const entry of yamlEntries(value.children)) {
    if (entry.key === 'branches') filters.branches = listValues(entryValue(entry, value.children));
    if (entry.key === 'branches-ignore') filters.branchesIgnore = true;
    if (entry.key === 'tags' || entry.key === 'tags-ignore') filters.tagsOnly = true;
  }
  if (filters.branches !== null || filters.branchesIgnore) filters.tagsOnly = false;
  return filters;
}

export function findWorkflowTriggers(source) {
  const lines = toYamlLines(source);
  const onIndex = lines.findIndex(
    (current) => current.indent === 0 && /^(["']?)on\1\s*:/.test(current.content),
  );
  if (onIndex === -1) return [];
  const onLine = lines[onIndex];
  const rest = onLine.content.replace(/^(["']?)on\1\s*:/, '');
  const children = yamlChildren(lines, onIndex + 1, 0);
  const value = yamlValue(rest, children);

  if (value.kind === 'unreadable') return [{ event: null, line: onLine.line, unreadable: true }];
  if (value.kind === 'scalar' || value.kind === 'list') {
    const items = value.kind === 'scalar' ? [{ value: value.value }] : value.items;
    return items.map((item) => ({
      event: item.value,
      line: item.line ?? onLine.line,
      branches: null,
      branchesIgnore: false,
      tagsOnly: false,
    }));
  }
  if (value.kind !== 'map') return [];

  return yamlEntries(value.children).map((entry) => ({
    event: entry.key,
    line: entry.line,
    ...(entry.key === 'push'
      ? pushFilters(entryValue(entry, value.children))
      : { branches: null, branchesIgnore: false, tagsOnly: false }),
  }));
}

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function computePnpmPatchHash(source, algorithm = 'md5-base32') {
  const normalized = source.replace(/\r\n/g, '\n');
  if (algorithm === 'sha256-hex') {
    return createHash('sha256').update(normalized, 'utf8').digest('hex');
  }
  const digest = createHash('md5').update(normalized, 'utf8').digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out.slice(0, 26);
}

function stripInlineYamlComment(text) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'" && (i === 0 || /[\s\[{,:]/.test(text[i - 1]))) {
      inSingle = true;
      continue;
    }
    if (ch === '"' && (i === 0 || /[\s\[{,:]/.test(text[i - 1]))) {
      inDouble = true;
      continue;
    }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function unquoteYamlScalar(raw) {
  const trimmed = stripInlineYamlComment(raw).trim();
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function parseYamlMappingLine(content) {
  const len = content.length;
  if (len === 0) return null;

  if (content[0] === "'") {
    let i = 1;
    while (i < len) {
      if (content[i] === "'") {
        if (content[i + 1] === "'") {
          i += 2;
          continue;
        }
        const key = content.slice(1, i).replace(/''/g, "'");
        let j = i + 1;
        while (j < len && (content[j] === ' ' || content[j] === '\t')) j++;
        if (content[j] !== ':') return null;
        if (j + 1 < len && content[j + 1] !== ' ' && content[j + 1] !== '\t') return null;
        return { key, rest: stripInlineYamlComment(content.slice(j + 1)).trim() };
      }
      i++;
    }
    return null;
  }

  if (content[0] === '"') {
    let i = 1;
    while (i < len) {
      if (content[i] === '\\') {
        i += 2;
        continue;
      }
      if (content[i] === '"') {
        let key;
        try {
          key = JSON.parse(content.slice(0, i + 1));
        } catch {
          key = content.slice(1, i);
        }
        let j = i + 1;
        while (j < len && (content[j] === ' ' || content[j] === '\t')) j++;
        if (content[j] !== ':') return null;
        if (j + 1 < len && content[j + 1] !== ' ' && content[j + 1] !== '\t') return null;
        return { key, rest: stripInlineYamlComment(content.slice(j + 1)).trim() };
      }
      i++;
    }
    return null;
  }

  for (let i = 0; i < len; i++) {
    if (content[i] === ':' && (i + 1 === len || content[i + 1] === ' ' || content[i + 1] === '\t')) {
      const key = content.slice(0, i).trimEnd();
      if (!key) return null;
      return { key, rest: stripInlineYamlComment(content.slice(i + 1)).trim() };
    }
  }

  return null;
}

function splitTopLevelCommas(text) {
  const parts = [];
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (depth > 0) depth--;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseYamlFlowMap(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  const inner = trimmed.slice(1, -1).trim();
  const out = {};
  if (!inner) return out;
  for (const part of splitTopLevelCommas(inner)) {
    const parsed = parseYamlMappingLine(part.trim());
    if (!parsed) continue;
    out[parsed.key] = parsed.rest;
  }
  return out;
}

const PATCH_HASH_REF_RE = /(?:\(patch_hash=([^)\s'"]+)|_patch_hash=([^_()\s:'",]+))/g;

export function parsePnpmLockPatches(source) {
  const entries = [];
  const seenPatchHashes = new Map();
  const lines = source.split('\n');

  let inPatchedDeps = false;
  let entryIndent = null;
  let currentEntry = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx].endsWith('\r') ? lines[idx].slice(0, -1) : lines[idx];
    const trimmedStart = rawLine.trimStart();
    if (!trimmedStart || trimmedStart.startsWith('#')) continue;

    const indent = rawLine.length - trimmedStart.length;

    if (inPatchedDeps) {
      if (indent === 0) {
        inPatchedDeps = false;
        entryIndent = null;
        currentEntry = null;
      } else {
        if (entryIndent === null) entryIndent = indent;
        if (indent === entryIndent) {
          const parsed = parseYamlMappingLine(trimmedStart);
          if (parsed) {
            const entry = {
              pkg: parsed.key,
              hash: null,
              hashLine: null,
              path: null,
              pathLine: null,
              line: lineNum,
            };
            if (parsed.rest.startsWith('{')) {
              const flow = parseYamlFlowMap(parsed.rest);
              if (flow) {
                if (flow.hash !== undefined) {
                  entry.hash = unquoteYamlScalar(flow.hash) || null;
                  entry.hashLine = lineNum;
                }
                if (flow.path !== undefined) {
                  entry.path = unquoteYamlScalar(flow.path) || null;
                  entry.pathLine = lineNum;
                }
              }
            } else if (parsed.rest && !/^(?:null|~)$/.test(parsed.rest)) {
              entry.hash = unquoteYamlScalar(parsed.rest) || null;
              entry.hashLine = lineNum;
            }
            entries.push(entry);
            currentEntry = entry;
          }
        } else if (indent > entryIndent && currentEntry) {
          const parsed = parseYamlMappingLine(trimmedStart);
          if (parsed) {
            if (parsed.key === 'hash') {
              currentEntry.hash = unquoteYamlScalar(parsed.rest) || null;
              currentEntry.hashLine = lineNum;
            } else if (parsed.key === 'path') {
              currentEntry.path = unquoteYamlScalar(parsed.rest) || null;
              currentEntry.pathLine = lineNum;
            }
          }
        }
      }
    }

    if (indent === 0 && !inPatchedDeps) {
      const parsed = parseYamlMappingLine(trimmedStart);
      if (parsed && parsed.key === 'patchedDependencies') {
        if (parsed.rest.startsWith('{')) {
          const flow = parseYamlFlowMap(parsed.rest);
          if (flow) {
            for (const [pkg, rawVal] of Object.entries(flow)) {
              const entry = {
                pkg,
                hash: null,
                hashLine: null,
                path: null,
                pathLine: null,
                line: lineNum,
              };
              if (rawVal.startsWith('{')) {
                const inner = parseYamlFlowMap(rawVal);
                if (inner) {
                  if (inner.hash !== undefined) {
                    entry.hash = unquoteYamlScalar(inner.hash) || null;
                    entry.hashLine = lineNum;
                  }
                  if (inner.path !== undefined) {
                    entry.path = unquoteYamlScalar(inner.path) || null;
                    entry.pathLine = lineNum;
                  }
                }
              } else if (rawVal && !/^(?:null|~)$/.test(rawVal)) {
                entry.hash = unquoteYamlScalar(rawVal) || null;
                entry.hashLine = lineNum;
              }
              entries.push(entry);
            }
          }
        } else if (!parsed.rest) {
          inPatchedDeps = true;
          entryIndent = null;
          currentEntry = null;
        }
      }
    }

    if (rawLine.includes('patch_hash=')) {
      const uncommented = stripInlineYamlComment(rawLine);
      PATCH_HASH_REF_RE.lastIndex = 0;
      let match;
      while ((match = PATCH_HASH_REF_RE.exec(uncommented)) !== null) {
        const hash = match[1] ?? match[2];
        if (hash && !seenPatchHashes.has(hash)) {
          seenPatchHashes.set(hash, lineNum);
        }
      }
    }
  }

  return {
    entries,
    patchHashRefs: [...seenPatchHashes.entries()].map(([hash, line]) => ({ hash, line })),
  };
}

export function parsePnpmWorkspacePatches(source) {
  const entries = [];
  const lines = source.split('\n');
  let inPatchedDeps = false;
  let entryIndent = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx].endsWith('\r') ? lines[idx].slice(0, -1) : lines[idx];
    const trimmedStart = rawLine.trimStart();
    if (!trimmedStart || trimmedStart.startsWith('#')) continue;

    const indent = rawLine.length - trimmedStart.length;

    if (inPatchedDeps) {
      if (indent === 0) {
        inPatchedDeps = false;
        entryIndent = null;
      } else {
        if (entryIndent === null) entryIndent = indent;
        if (indent === entryIndent) {
          const parsed = parseYamlMappingLine(trimmedStart);
          if (parsed) {
            entries.push({
              pkg: parsed.key,
              rawPath: unquoteYamlScalar(parsed.rest),
              line: lineNum,
            });
          }
        }
      }
    }

    if (indent === 0 && !inPatchedDeps) {
      const parsed = parseYamlMappingLine(trimmedStart);
      if (parsed && parsed.key === 'patchedDependencies') {
        if (parsed.rest.startsWith('{')) {
          const flow = parseYamlFlowMap(parsed.rest);
          if (flow) {
            for (const [pkg, rawVal] of Object.entries(flow)) {
              entries.push({
                pkg,
                rawPath: unquoteYamlScalar(rawVal),
                line: lineNum,
              });
            }
          }
        } else if (!parsed.rest) {
          inPatchedDeps = true;
          entryIndent = null;
        }
      }
    }
  }

  return entries;
}
