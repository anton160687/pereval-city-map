const families = [
  { pattern: /(?:^|\/)deepseek(?:[- .]|$)/i, logo: 'deepseek', name: 'DeepSeek' },
  { pattern: /(?:^|\/)claude(?:[- .]|$)/i, logo: 'claude', name: 'Claude' },
  { pattern: /(?:^|\/)(?:(?:chat)?gpt|o[134])(?:[- .]|$)/i, logo: 'openai', name: 'OpenAI' },
  { pattern: /(?:^|\/)gemini(?:[- .]|$)/i, logo: 'gemini', name: 'Gemini' },
];

export function modelIdentity(model: string) {
  const value = model.trim();
  const family = families.find(({ pattern }) => pattern.test(value));
  if (family) return { logo: family.logo, label: `${family.name} · ${value}` };
  if (value.toLowerCase() === 'auto') return { logo: null, label: 'Автовыбор модели' };
  return { logo: null, label: value || 'Модель не указана' };
}
