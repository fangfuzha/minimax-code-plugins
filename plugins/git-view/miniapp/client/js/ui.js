// 共享的小型状态块与控件。
import { h } from './dom.js';
import { icon } from './icons.js';
import { describeError, statusLabel } from './format.js';

export function spinner() {
  return h('span', { class: 'spinner', 'aria-hidden': 'true' });
}

export function loadingBlock(text = '加载中…') {
  return h('div', { class: 'state state-loading', 'aria-busy': 'true' }, [
    spinner(),
    h('div', { class: 'state-title', text }),
  ]);
}

export function errorBlock(error, onRetry, { compact = false } = {}) {
  const { title, message } = describeError(error);
  return h('div', { class: compact ? 'state state-compact' : 'state' }, [
    icon('warning', { size: 22, className: 'state-icon' }),
    h('div', { class: 'state-title', text: title }),
    message ? h('div', { class: 'state-desc', text: message }) : null,
    onRetry
      ? h('button', { type: 'button', class: 'btn state-action', onclick: onRetry }, [icon('refresh', { size: 13 }), '重试'])
      : null,
  ]);
}

export function emptyBlock({ iconName = 'info', title = '', description = '', action = null } = {}) {
  return h('div', { class: 'state' }, [
    icon(iconName, { size: 22, className: 'state-icon' }),
    title ? h('div', { class: 'state-title', text: title }) : null,
    description ? h('div', { class: 'state-desc', text: description }) : null,
    action ? h('button', { type: 'button', class: 'btn state-action', onclick: action.onClick, text: action.label }) : null,
  ]);
}

export function inlineError(text, onRetry) {
  return h('span', { class: 'inline-error' }, [
    icon('warning', { size: 12 }),
    h('span', { text }),
    onRetry ? h('button', { type: 'button', class: 'btn', onclick: onRetry, text: '重试' }) : null,
  ]);
}

export function statusBadge(status, { title } = {}) {
  const key = ['M', 'A', 'D', 'R', 'C', 'T', 'U', '?'].includes(status) ? status : '?';
  return h('span', { class: `status-badge st-${key}`, title: title ?? statusLabel(key), text: key });
}

export function backButton(onClick, label = '返回') {
  return h('button', { type: 'button', class: 'back-btn', onclick: onClick }, [icon('back', { size: 13 }), label]);
}
