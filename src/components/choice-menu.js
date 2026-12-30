/** 页内单选菜单。当前选项用勾号标出，键盘可在选项间移动。 */
import { el, icon } from '../dom.js';

let nextMenuId = 0;
let closeOpenMenu = null;

export function closeChoiceMenu() {
  closeOpenMenu?.();
}

export function choiceMenu({ label, choices = [], value, onSelect, controlled = false }) {
  const menuLabel = el('span', { class: 'choice-menu__label' });
  const menu = el('div', {
    id: `choice-menu-${++nextMenuId}`, class: 'choice-menu__popup', role: 'menu', 'aria-label': label, hidden: true,
  });
  const trigger = el('button', {
    class: 'choice-menu__button', type: 'button',
    'aria-haspopup': 'menu', 'aria-controls': menu.id, 'aria-expanded': 'false',
    onClick: () => menu.hidden ? open() : close(true),
  }, [menuLabel]);
  const node = el('div', { class: 'choice-menu', onKeydown: handleKey }, [trigger, menu]);
  let options = [];
  let selected = null;

  function setChoices(choices, value) {
    close();
    options = choices.map(([key, text]) => el('button', {
      class: 'choice-menu__option', type: 'button', role: 'menuitemradio', tabIndex: -1,
      value: String(key), onClick: pick,
    }, [el('span', { class: 'choice-menu__option-text', text }), menuIcon(icon.check)]));
    menu.replaceChildren(...options);
    setValue(value);
  }

  function setValue(value) {
    selected = options.find((option) => option.value === String(value)) || options[0];
    for (const option of options) option.setAttribute('aria-checked', String(option === selected));
    menuLabel.textContent = selected?.textContent || '';
    trigger.setAttribute('aria-label', selected ? `${label}：${menuLabel.textContent}` : label);
    trigger.disabled = !selected;
  }

  function pick(event) {
    const option = event.currentTarget;
    close();
    if (option !== selected) {
      if (!controlled) setValue(option.value);
      onSelect(option.value);
    }
    trigger.focus({ preventScroll: true });
  }

  function open() {
    if (trigger.disabled || trigger.getAttribute('aria-disabled') === 'true') return;
    closeChoiceMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    closeOpenMenu = close;
    document.addEventListener('pointerdown', dismissOutside, true);
    window.visualViewport?.addEventListener('resize', fitToViewport);
    fitToViewport();
    selected.focus({ preventScroll: true });
    menu.scrollTop = Math.max(0, selected.offsetTop + selected.offsetHeight - menu.clientHeight);
  }

  function fitToViewport() {
    menu.style.removeProperty('--choice-menu-space');
    const viewportTop = window.visualViewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (window.visualViewport?.height ?? window.innerHeight);
    const topbar = node.closest('.overview-page')?.querySelector('.topbar');
    const visibleTop = Math.max(viewportTop, topbar?.getBoundingClientRect().bottom ?? 0);
    menu.style.removeProperty('translate');
    const viewportLeft = window.visualViewport?.offsetLeft ?? 0;
    const viewportRight = viewportLeft + (window.visualViewport?.width ?? document.documentElement.clientWidth);
    const bounds = menu.getBoundingClientRect();
    const shift = Math.max(viewportLeft + 8 - bounds.left, Math.min(0, viewportRight - 8 - bounds.right));
    if (shift) menu.style.translate = `${shift}px`;
    const anchor = node.getBoundingClientRect();
    const below = viewportBottom - anchor.bottom - 8;
    const above = anchor.top - visibleTop - 8;
    const opensAbove = below < menu.offsetHeight && above > below;
    menu.classList.toggle('choice-menu__popup--above', opensAbove);
    menu.style.setProperty('--choice-menu-space', `${Math.max(48, opensAbove ? above : below)}px`);
  }

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    closeOpenMenu = null;
    document.removeEventListener('pointerdown', dismissOutside, true);
    window.visualViewport?.removeEventListener('resize', fitToViewport);
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function dismissOutside(event) {
    if (!node.contains(event.target)) close();
  }

  function handleKey(event) {
    if (menu.hidden) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        open();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Tab') {
      close(true);
      return;
    }
    const index = options.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % options.length;
    if (event.key === 'ArrowUp') next = index < 1 ? options.length - 1 : index - 1;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = options.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    options[next].focus();
  }

  setChoices(choices, value);
  return { node, button: trigger, setChoices, setValue, close };
}

function menuIcon(svg) {
  return el('span', { class: 'choice-menu__icon', html: svg, 'aria-hidden': 'true' });
}
