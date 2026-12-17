// 页面内自绘取色浮层：hex ↔ RGB ↔ HSV 转换与交互（SV 方块 / 色相条 / hex 输入）
export const HEX_RE = /^#[0-9a-f]{6}$/;

function clamp01(n) {
  return Math.min(1, Math.max(0, n));
}

function normalizeHue(h) {
  const value = Number(h) || 0;
  const mod = value % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function normalizeHex(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return HEX_RE.test(s) ? s : null;
}

export function hexToRgb(hex) {
  const normalized = normalizeHex(hex);
  if (!normalized) return null;
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16),
  };
}

export function rgbToHex(r, g, b) {
  const channel = (v) => Math.round(Math.min(255, Math.max(0, Number(v) || 0))).toString(16).padStart(2, '0');
  return '#' + channel(r) + channel(g) + channel(b);
}

export function rgbToHsv(r, g, b) {
  const rn = (Number(r) || 0) / 255;
  const gn = (Number(g) || 0) / 255;
  const bn = (Number(b) || 0) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

export function hsvToRgb(h, s, v) {
  const hue = normalizeHue(h) / 60;
  const sat = clamp01(s);
  const val = clamp01(v);
  const c = val * sat;
  const x = c * (1 - Math.abs((hue % 2) - 1));
  const m = val - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 1) { r = c; g = x; }
  else if (hue < 2) { r = x; g = c; }
  else if (hue < 3) { g = c; b = x; }
  else if (hue < 4) { g = x; b = c; }
  else if (hue < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

export function hsvToHex(h, s, v) {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

export function hexToHsv(hex) {
  const rgb = hexToRgb(hex);
  return rgb ? rgbToHsv(rgb.r, rgb.g, rgb.b) : null;
}

// 每个颜色字段创建一个浮层控制器：只负责取色 UI 与交互，落盘/预览通过回调交给设置面板
export function createColorPicker(options) {
  const {
    field,
    popoverId,
    svId,
    svThumbId,
    hueId,
    hueThumbId,
    hexInputId,
    hexErrorId,
    onPreview,
    onCommit,
  } = options;
  const popover = document.getElementById(popoverId);
  const sv = document.getElementById(svId);
  const svThumb = document.getElementById(svThumbId);
  const hue = document.getElementById(hueId);
  const hueThumb = document.getElementById(hueThumbId);
  const hexInput = document.getElementById(hexInputId);
  const hexError = document.getElementById(hexErrorId);

  let h = 0;
  let s = 0;
  let v = 0;
  let hex = '#000000';
  let lastValidHex = '#000000';
  let openedHex = '#000000';
  let open = false;
  let drag = null;

  function applyHsvFromHex(raw, { preserveHue = true } = {}) {
    const normalized = normalizeHex(raw);
    if (!normalized) return false;
    const rgb = hexToRgb(normalized);
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    // 黑/白/灰等无彩色不改变内部色相，避免色相跳回 0
    if (!preserveHue || (hsv.s !== 0 && hsv.v !== 0)) h = hsv.h;
    s = hsv.s;
    v = hsv.v;
    hex = normalized;
    lastValidHex = normalized;
    return true;
  }

  function setHexInvalid(invalid) {
    if (hexInput) hexInput.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    if (hexError) hexError.hidden = !invalid;
  }

  function render({ updateInput = true } = {}) {
    const hueColor = hsvToHex(h, 1, 1);
    if (sv) {
      if (sv.style && typeof sv.style.setProperty === 'function') sv.style.setProperty('--color-hue', hueColor);
      sv.setAttribute('aria-valuetext', hex);
      sv.setAttribute('aria-valuenow', String(Math.round(s * 100)));
    }
    if (svThumb && svThumb.style) {
      svThumb.style.left = (s * 100).toFixed(2) + '%';
      svThumb.style.top = ((1 - v) * 100).toFixed(2) + '%';
    }
    if (hue) {
      hue.setAttribute('aria-valuenow', String(Math.round(h)));
      hue.setAttribute('aria-valuetext', hex);
    }
    if (hueThumb && hueThumb.style) {
      hueThumb.style.left = ((h / 360) * 100).toFixed(2) + '%';
    }
    if (updateInput && hexInput) {
      hexInput.value = hex;
      setHexInvalid(false);
    }
  }

  function previewFromHsv() {
    const nextHex = hsvToHex(h, s, v);
    if (nextHex !== hex) {
      hex = nextHex;
      lastValidHex = hex;
      onPreview(hex);
    }
    render({ updateInput: true });
  }

  function commitIfChanged() {
    if (hex === openedHex) return;
    openedHex = hex;
    onCommit(hex);
  }

  function isDirty() {
    if (hex !== openedHex) return true;
    if (hexInput) {
      const raw = normalizeHex(hexInput.value);
      if (raw === null) return true;
      return raw !== openedHex;
    }
    return false;
  }

  function handleHexInput() {
    if (!hexInput) return;
    const parsed = normalizeHex(hexInput.value);
    if (!parsed) {
      setHexInvalid(true);
      return;
    }
    setHexInvalid(false);
    const changed = parsed !== hex;
    applyHsvFromHex(parsed, { preserveHue: true });
    render({ updateInput: false });
    if (changed) onPreview(parsed);
  }

  function finalizeHexInput({ commit = true, restore = true } = {}) {
    if (!hexInput) return;
    const parsed = normalizeHex(hexInput.value);
    if (parsed === null) {
      if (restore) {
        hexInput.value = lastValidHex;
        setHexInvalid(false);
      }
      if (commit) commitIfChanged();
      return;
    }
    setHexInvalid(false);
    if (parsed !== hex) {
      applyHsvFromHex(parsed, { preserveHue: true });
      render({ updateInput: false });
      onPreview(parsed);
    }
    if (restore && hexInput.value !== hex) hexInput.value = hex;
    if (commit) commitIfChanged();
  }

  function pointerFraction(element, event) {
    let rect = null;
    if (element && typeof element.getBoundingClientRect === 'function') rect = element.getBoundingClientRect();
    if (!rect) rect = { left: 0, top: 0, width: 1, height: 1 };
    const width = rect.width || 1;
    const height = rect.height || 1;
    return {
      x: clamp01((Number(event.clientX) - rect.left) / width),
      y: clamp01((Number(event.clientY) - rect.top) / height),
    };
  }

  function capturePointer(element, event) {
    if (!element || typeof element.setPointerCapture !== 'function' || event.pointerId === undefined || event.pointerId === null) return;
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // 忽略无捕获能力的 DOM 环境
    }
  }

  function releasePointer(element, event) {
    if (!element || typeof element.releasePointerCapture !== 'function' || !event || event.pointerId === undefined || event.pointerId === null) return;
    try {
      element.releasePointerCapture(event.pointerId);
    } catch {
      // 忽略
    }
  }

  function handleSvPointerDown(event) {
    if (event && event.button !== undefined && event.button !== 0) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    drag = 'sv';
    capturePointer(sv, event);
    const p = pointerFraction(sv, event);
    s = p.x;
    v = 1 - p.y;
    previewFromHsv();
  }

  function handleSvPointerMove(event) {
    if (drag !== 'sv') return;
    const p = pointerFraction(sv, event);
    s = p.x;
    v = 1 - p.y;
    previewFromHsv();
  }

  function handleHuePointerDown(event) {
    if (event && event.button !== undefined && event.button !== 0) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    drag = 'hue';
    capturePointer(hue, event);
    const p = pointerFraction(hue, event);
    h = p.x * 360;
    previewFromHsv();
  }

  function handleHuePointerMove(event) {
    if (drag !== 'hue') return;
    const p = pointerFraction(hue, event);
    h = p.x * 360;
    previewFromHsv();
  }

  function finishDrag(event) {
    if (!drag) return;
    const element = drag === 'sv' ? sv : hue;
    releasePointer(element, event);
    drag = null;
    if (hexInput && normalizeHex(hexInput.value) === null) {
      hexInput.value = hex;
      setHexInvalid(false);
    }
    commitIfChanged();
  }

  function handleSvKeydown(event) {
    const step = event.shiftKey ? 0.1 : 0.01;
    let handled = true;
    if (event.key === 'ArrowLeft') s = clamp01(s - step);
    else if (event.key === 'ArrowRight') s = clamp01(s + step);
    else if (event.key === 'ArrowUp') v = clamp01(v + step);
    else if (event.key === 'ArrowDown') v = clamp01(v - step);
    else handled = false;
    if (!handled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    previewFromHsv();
    commitIfChanged();
  }

  function handleHueKeydown(event) {
    const step = event.shiftKey ? 36 : 3.6;
    let handled = true;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') h = normalizeHue(h - step);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') h = normalizeHue(h + step);
    else handled = false;
    if (!handled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    previewFromHsv();
    commitIfChanged();
  }

  function handleHexKeydown(event) {
    if (event.key !== 'Enter') return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    finalizeHexInput({ commit: true, restore: true });
  }

  if (sv) {
    sv.addEventListener('pointerdown', handleSvPointerDown);
    sv.addEventListener('pointermove', handleSvPointerMove);
    sv.addEventListener('pointerup', finishDrag);
    sv.addEventListener('pointercancel', finishDrag);
    sv.addEventListener('keydown', handleSvKeydown);
  }
  if (hue) {
    hue.addEventListener('pointerdown', handleHuePointerDown);
    hue.addEventListener('pointermove', handleHuePointerMove);
    hue.addEventListener('pointerup', finishDrag);
    hue.addEventListener('pointercancel', finishDrag);
    hue.addEventListener('keydown', handleHueKeydown);
  }
  if (hexInput) {
    hexInput.addEventListener('input', handleHexInput);
    hexInput.addEventListener('change', () => finalizeHexInput({ commit: true, restore: true }));
    hexInput.addEventListener('blur', () => finalizeHexInput({ commit: true, restore: true }));
    hexInput.addEventListener('keydown', handleHexKeydown);
  }

  function sync(nextHex) {
    const normalized = normalizeHex(nextHex) || '#000000';
    applyHsvFromHex(normalized, { preserveHue: true });
    openedHex = hex;
    drag = null;
    render({ updateInput: true });
  }

  function openPopover(startHex) {
    sync(startHex);
    open = true;
    if (popover) {
      popover.hidden = false;
      popover.classList.add('open');
    }
  }

  function closePopover({ commit = true } = {}) {
    if (!open) return;
    if (hexInput) {
      const parsed = normalizeHex(hexInput.value);
      if (parsed !== null) {
        if (parsed !== hex) {
          applyHsvFromHex(parsed, { preserveHue: true });
          render({ updateInput: false });
          onPreview(parsed);
        }
        if (hexInput.value !== hex) hexInput.value = hex;
        setHexInvalid(false);
      } else {
        hexInput.value = lastValidHex;
        setHexInvalid(false);
      }
    }
    if (commit) commitIfChanged();
    open = false;
    drag = null;
    if (popover) {
      popover.hidden = true;
      popover.classList.remove('open');
    }
  }

  function contains(node) {
    if (!node || !popover) return false;
    if (node === popover) return true;
    return typeof popover.contains === 'function' && popover.contains(node);
  }

  return {
    field,
    openPopover,
    closePopover,
    sync,
    contains,
    isOpen: () => open,
    isDirty,
    getHex: () => hex,
  };
}
