// Tiny DOM helpers for the HTML overlay UI.
import { click } from '../core/audio';

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; style?: Partial<CSSStyleDeclaration> | string };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K | string, props?: Props | null, ...children: (Child | Child[])[]): HTMLElement {
  const [t, ...classes] = (tag as string).split('.');
  const el = document.createElement(t || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = (el.className ? el.className + ' ' : '') + v;
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else Object.assign(el.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'html') el.innerHTML = String(v);
      else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function btn(label: string | Node, onClick: () => void, cls = '', opts: { disabled?: boolean; title?: string } = {}): HTMLButtonElement {
  const b = h('button.btn' + (cls ? '.' + cls.split(' ').join('.') : ''), { title: opts.title }, label) as HTMLButtonElement;
  b.disabled = !!opts.disabled;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (b.disabled) return;
    click();
    onClick();
  });
  return b;
}

export const ui = (): HTMLElement => document.getElementById('ui')!;

export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

let toastHost: HTMLElement | null = null;
export function toast(msg: string, kind: 'info' | 'good' | 'bad' | 'war' = 'info', ms = 4200): void {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div.toasts');
    document.body.append(toastHost);
  }
  const t = h('div.toast.' + kind, null, msg);
  toastHost.prepend(t);
  while (toastHost.children.length > 6) toastHost.lastChild?.remove();
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 500);
  }, ms);
}

/** Modal panel with optional scene art header. Returns close fn. */
export function modal(content: HTMLElement, opts: { wide?: boolean; onClose?: () => void; closable?: boolean } = {}): () => void {
  const back = h('div.modal-back');
  const box = h('div.modal' + (opts.wide ? '.wide' : ''), null, content);
  back.append(box);
  ui().append(back);
  const close = () => {
    back.classList.add('out');
    setTimeout(() => back.remove(), 180);
    window.removeEventListener('keydown', onKey);
    opts.onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && opts.closable !== false) {
      e.stopPropagation();
      close();
    }
  };
  if (opts.closable !== false) {
    window.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) close();
    });
  }
  return close;
}

export function tooltip(el: HTMLElement, text: () => string): void {
  let tip: HTMLElement | null = null;
  el.addEventListener('mouseenter', () => {
    tip = h('div.tip', { html: text() });
    document.body.append(tip);
    const r = el.getBoundingClientRect();
    tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, r.left) + 'px';
    tip.style.top = r.top - tip.offsetHeight - 8 + 'px';
    if (r.top - tip.offsetHeight - 8 < 0) tip.style.top = r.bottom + 8 + 'px';
  });
  el.addEventListener('mouseleave', () => {
    tip?.remove();
    tip = null;
  });
}

export function bar(frac: number, color: string, cls = ''): HTMLElement {
  return h('div.bar' + (cls ? '.' + cls : ''), null, h('div', { style: { width: `${Math.max(0, Math.min(1, frac)) * 100}%`, background: color } }));
}
