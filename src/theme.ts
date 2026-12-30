/**
 * The theme: System, Light or Dark. This script stands in the head of each page, so a chosen theme is there with
 * the first paint. The choice stays in the visitor's browser, and "System" removes it again. Without scripts the
 * page follows the system and shows no switch.
 */
export const themeScript = `
(() => {
  const KEY = 'theme';
  const root = document.documentElement;
  const saved = () => {
    try {
      const theme = localStorage.getItem(KEY);
      return theme === 'light' || theme === 'dark' ? theme : 'system';
    } catch {
      return 'system';
    }
  };
  let choice = saved();
  // Whether the choice on this page couldn’t be saved. Then what can be read is older than the choice.
  let unsaved = false;
  const show = () => {
    if (choice === 'system') delete root.dataset.theme;
    else root.dataset.theme = choice;
    for (const button of document.querySelectorAll('.theme button')) button.setAttribute('aria-pressed', button.value === choice);
  };
  const reload = () => { unsaved = false; choice = saved(); show(); };
  show();
  addEventListener('DOMContentLoaded', () => {
    const box = document.querySelector('.theme');
    box.addEventListener('click', ({ target }) => {
      const button = target.closest('button');
      if (!button) return;
      choice = button.value;
      try {
        if (choice === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, choice);
        unsaved = false;
      } catch {
        unsaved = true;
        // The browser refuses to save it, so the choice lasts until the page closes.
      }
      show();
    });
    box.hidden = false;
    show();
  });
  // Another tab changed it, or the visitor comes back with the browser's back button.
  addEventListener('storage', reload);
  addEventListener('pageshow', ({ persisted }) => persisted && !unsaved && reload());
})();
`;

/** Lets the content security policy run this one inline script. It changes with every change of the script. */
export const themeHash = 'sha256-8xv5Nvcjpxq4VEQQYrpspw3eRpNJnu/isqkN9wMgO7M=';

export const themeSwitch = `<div class="theme" role="group" aria-label="Theme" hidden>${['System', 'Light', 'Dark']
  .map((label) => `<button type="button" value="${label.toLowerCase()}" aria-pressed="${label === 'System'}">${label}</button>`).join('')}</div>`;
