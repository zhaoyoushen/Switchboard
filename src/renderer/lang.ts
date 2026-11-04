import { I18nKey, Lang, t, tr } from '../shared/i18n';

let lang: Lang = 'zh';

export const getLang = () => lang;
export const setLang = (l: Lang) => {
  lang = l;
};

/** 翻译 key */
export const L = (key: I18nKey, params?: Record<string, string | number>) => t(lang, key, params);
/** 翻译消息（可能是消息引用，也可能是普通文本） */
export const TR = (s: string | undefined) => tr(lang, s);

/**
 * 按当前语言刷新页面上的静态文字：
 * data-i18n → innerHTML（字典里的内容是我们自己的，可以带 <kbd>/<code>）
 * data-i18n-title → title，data-i18n-ph → placeholder
 */
export function applyI18n(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.innerHTML = L(el.dataset.i18n as I18nKey)));
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => (el.title = L(el.dataset.i18nTitle as I18nKey)));
  root
    .querySelectorAll<HTMLInputElement>('[data-i18n-ph]')
    .forEach((el) => (el.placeholder = L(el.dataset.i18nPh as I18nKey)));
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}
