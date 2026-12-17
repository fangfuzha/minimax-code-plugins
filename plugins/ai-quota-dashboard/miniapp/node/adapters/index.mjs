// 8 家 AI 服务商额度查询适配器
// 每个适配器接收 apiKey，返回统一格式：
//   { provider, status: 'ok' | 'error' | 'unconfigured', data?, error? }
// 适配器内部不抛异常，失败时返回 status: 'error'。
// 仅使用 Node 18+ 内置的 fetch，不依赖任何外部包。

import { queryMinimax } from './minimax.mjs';
import { queryOpenAI } from './openai.mjs';
import { queryAnthropic } from './anthropic.mjs';
import { queryDeepSeek } from './deepseek.mjs';
import { queryZhipu } from './zhipu.mjs';
import { queryKimi } from './kimi.mjs';
import { queryVolcengine } from './volcengine.mjs';
import { queryOpencode } from './opencode.mjs';

// 全部适配器注册表（provider -> 适配器函数）
export const ADAPTERS = {
  minimax: queryMinimax,
  openai: queryOpenAI,
  anthropic: queryAnthropic,
  deepseek: queryDeepSeek,
  zhipu: queryZhipu,
  kimi: queryKimi,
  volcengine: queryVolcengine,
  opencode: queryOpencode,
};

// provider 列表（保持展示顺序）
export const PROVIDERS = ['minimax', 'openai', 'anthropic', 'deepseek', 'zhipu', 'kimi', 'volcengine', 'opencode'];
