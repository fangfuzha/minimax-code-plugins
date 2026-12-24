// 行内 token 级 LCS：给 diff 行配对提供 changed 段；纯函数，无 import、无 DOM。
// 返回 { old: [{ text, changed }], new: [{ text, changed }] }，两侧拼接严格等于原文。

const TOKEN_RE = /\s+|[A-Za-z0-9_]+|[\s\S]/gu;
const MAX_TOKENS = 600;
const MAX_DP_CELLS = 400000;

function tokenize(text) {
  return text.match(TOKEN_RE) ?? [];
}

function mergeSegments(tokens, flags) {
  const segments = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const changed = flags[i] === 1;
    const last = segments[segments.length - 1];
    if (last && last.changed === changed) last.text += tokens[i];
    else segments.push({ text: tokens[i], changed });
  }
  return segments;
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

// 超长行回退：公共前缀 + 公共后缀，字符级标记，O(n)。
function charFallback(oldText, newText) {
  const oldLen = oldText.length;
  const newLen = newText.length;
  const minLen = Math.min(oldLen, newLen);
  let prefix = 0;
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix += 1;
  if (prefix > 0 && prefix < oldLen && prefix < newLen) {
    // 不要从代理对中间切开
    if (isHighSurrogate(oldText.charCodeAt(prefix - 1)) && isLowSurrogate(oldText.charCodeAt(prefix))) prefix -= 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldLen - 1 - suffix) === newText.charCodeAt(newLen - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (suffix > 0) {
    const oldBoundary = oldLen - suffix;
    const newBoundary = newLen - suffix;
    if (
      oldBoundary > 0 &&
      newBoundary > 0 &&
      isLowSurrogate(oldText.charCodeAt(oldBoundary)) &&
      isHighSurrogate(oldText.charCodeAt(oldBoundary - 1))
    ) {
      suffix -= 1;
    }
  }
  const buildSide = (text, len) => {
    const segments = [];
    const midEnd = len - suffix;
    const prefixText = text.slice(0, prefix);
    const midText = text.slice(prefix, midEnd);
    const suffixText = text.slice(midEnd);
    if (prefixText) segments.push({ text: prefixText, changed: false });
    if (midText) segments.push({ text: midText, changed: true });
    if (suffixText) segments.push({ text: suffixText, changed: false });
    return segments;
  };
  return { old: buildSide(oldText, oldLen), new: buildSide(newText, newLen) };
}

export function computeInlineDiff(oldText, newText) {
  const a = String(oldText ?? '');
  const b = String(newText ?? '');
  if (a === b) {
    if (!a) return { old: [], new: [] };
    return { old: [{ text: a, changed: false }], new: [{ text: b, changed: false }] };
  }
  if (!a) return { old: [], new: [{ text: b, changed: true }] };
  if (!b) return { old: [{ text: a, changed: true }], new: [] };

  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  const n = tokensA.length;
  const m = tokensB.length;
  if (n > MAX_TOKENS || m > MAX_TOKENS || (n + 1) * (m + 1) > MAX_DP_CELLS) {
    return charFallback(a, b);
  }

  // 后缀 LCS 表：dp[i][j] = tokensA[i..] 与 tokensB[j..] 的 LCS 长度
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = i * width;
    const nextRow = (i + 1) * width;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (tokensA[i] === tokensB[j]) dp[row + j] = dp[nextRow + j + 1] + 1;
      else {
        const del = dp[nextRow + j];
        const add = dp[row + j + 1];
        dp[row + j] = del >= add ? del : add;
      }
    }
  }

  const flagsA = new Uint8Array(n);
  const flagsB = new Uint8Array(m);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (tokensA[i] === tokensB[j]) {
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      flagsA[i] = 1;
      i += 1;
    } else {
      flagsB[j] = 1;
      j += 1;
    }
  }
  while (i < n) {
    flagsA[i] = 1;
    i += 1;
  }
  while (j < m) {
    flagsB[j] = 1;
    j += 1;
  }

  return { old: mergeSegments(tokensA, flagsA), new: mergeSegments(tokensB, flagsB) };
}
