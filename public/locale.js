const key = 'stillpoint-language';
const selected = new URLSearchParams(location.search).get('lang');
let stored;
try { stored = localStorage.getItem(key); } catch { /* Storage can be disabled. */ }
export let language = (selected ?? stored ?? navigator.language ?? 'en').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';

async function loadDictionary(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Could not load language resources');
  return response.json();
}

let copy = {};
let dass = { items: {}, choices: {} };
if (language === 'zh-CN') {
  try {
    [copy, dass] = await Promise.all([loadDictionary('/zh-CN.json'), loadDictionary('/dass-zh-CN.json')]);
  } catch {
    language = 'en';
  }
}
document.documentElement.lang = language;
export const t = (text) => Object.hasOwn(copy, text) ? copy[text] : text;
const itemNumber = (id) => /^Q(\d+)A?$/.exec(id)?.[1];
export const questionText = (id, text) => dass.items[itemNumber(id)] ?? t(text);
export const choiceText = (id, choice, index) => (itemNumber(id) ? dass.choices[index] : undefined) ?? t(choice.text);

if (language === 'zh-CN') {
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('script, style')) continue;
    const original = node.textContent.trim();
    const translated = t(original);
    if (translated === original) continue;
    const option = node.parentElement.closest('option');
    if (option && !option.hasAttribute('value')) option.value = option.value;
    node.textContent = node.textContent.replace(original, translated);
  }
  for (const node of document.querySelectorAll('[aria-label], [placeholder], meta[name="description"]')) {
    for (const attribute of ['aria-label', 'placeholder', 'content']) {
      if (node.hasAttribute(attribute)) node.setAttribute(attribute, t(node.getAttribute(attribute)));
    }
  }
}

const selector = document.querySelector('#language');
if (selector) {
  selector.value = language;
  selector.addEventListener('change', () => {
    try { localStorage.setItem(key, selector.value); } catch { /* The URL also carries the preference. */ }
    const url = new URL(location.href);
    url.searchParams.set('lang', selector.value);
    location.assign(url.href);
  });
}

for (const link of document.querySelectorAll('a[href^="/"]')) {
  const target = new URL(link.getAttribute('href'), location.href);
  if (language === 'zh-CN' || selected) {
    target.searchParams.set('lang', language);
    link.href = target.pathname + target.search + target.hash;
  }
}
