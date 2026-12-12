'use strict';

/** Пункты контекстного меню расширения: id -> скрипт, который выполняется на странице TFS. */
const MENU_ACTIONS = {
  'sprint-story-points-from-remaining': {
    title: 'Story Points = Remaining Work для US спринта',
    file: 'sprint-story-points.js',
  },
};

const TFS_PAGES = ['https://rxtfs.directum.ru/*'];

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, { title }] of Object.entries(MENU_ACTIONS)) {
      chrome.contextMenus.create({ id, title, contexts: ['all'], documentUrlPatterns: TFS_PAGES });
    }
  });
});

/**
 * Скрипт действия выполняется в мире страницы (MAIN), как и content.js:
 * запросы к REST API уходят под учёткой пользователя без отдельной авторизации.
 */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const action = MENU_ACTIONS[info.menuItemId];
  if (!action || !tab?.id) return;
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    files: [action.file],
  }).catch(e => console.warn('[cc-menu]', e));
});
