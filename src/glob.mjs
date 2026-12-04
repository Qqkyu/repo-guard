export function normalizePath(filePath) {
  return String(filePath).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function globToRegExp(pattern) {
  const normalized = normalizePath(pattern);
  let regex = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i++;
      continue;
    }

    if (ch === '?') {
      regex += '[^/]';
      i++;
      continue;
    }

    if (ch === '{') {
      const close = normalized.indexOf('}', i + 1);
      if (close !== -1) {
        const parts = normalized
          .slice(i + 1, close)
          .split(',')
          .map((part) => part.replace(/[.+^$|()[\]\\]/g, '\\$&'));
        regex += `(?:${parts.join('|')})`;
        i = close + 1;
        continue;
      }
    }

    if (/[.+^$|()[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i++;
  }

  regex += '$';
  return new RegExp(regex);
}

export function compileGlobs(patterns = []) {
  return patterns.map((pattern) => ({
    pattern,
    regex: globToRegExp(pattern),
  }));
}

export function matchesAny(filePath, compiled) {
  const normalized = normalizePath(filePath);
  for (const entry of compiled) {
    if (entry.regex.test(normalized)) return true;
  }
  return false;
}
