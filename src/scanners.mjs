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

export function findPythonComments(source) {
  const hits = [];
  const len = source.length;
  let i = 0;

  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n');
    i = nl === -1 ? len : nl + 1;
  }

  while (i < len) {
    const ch = source[i];

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const isTriple = source[i + 1] === quote && source[i + 2] === quote;
      if (isTriple) {
        i += 3;
        while (i < len) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === quote && source[i + 1] === quote && source[i + 2] === quote) {
            i += 3;
            break;
          }
          i++;
        }
        continue;
      }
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
      });
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    i++;
  }

  return hits;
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
