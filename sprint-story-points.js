/**
 * Действие контекстного меню: у каждой User Story просматриваемого спринта
 * Story Points := Remaining Work на момент нажатия.
 *
 * Remaining Work у US — сумма Remaining Work её дочерних задач в этом спринте,
 * то же число, что TFS показывает у истории на доске задач. US без задач в спринте пропускаются,
 * чтобы не обнулить им оценку.
 *
 * Выполняется в мире страницы по клику в меню (см. background.js), каждый раз заново.
 */
(async () => {
  'use strict';

  const STORY_TYPE = 'User Story';
  const STORY_POINTS = 'Microsoft.VSTS.Scheduling.StoryPoints';
  const REMAINING_WORK = 'Microsoft.VSTS.Scheduling.RemainingWork';
  const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
  const MAX_IDS_PER_REQUEST = 200;
  const MAX_LINES_IN_DIALOG = 30;
  const LOG_PREFIX = '[cc-story-points]';

  if (window.__ccStoryPointsRunning) return;
  window.__ccStoryPointsRunning = true;
  try {
    await run();
  } catch (e) {
    console.warn(LOG_PREFIX, e);
    alert(`Story Points не обновлены: ${e.message}`);
  } finally {
    window.__ccStoryPointsRunning = false;
  }

  async function run() {
    const page = sprintPage();
    const iteration = await findIteration(page);
    const stories = await storiesWithRemainingWork(page, iteration);

    const changes = stories.filter(s => s.remaining !== null && s.remaining !== s.storyPoints);
    const withoutTasks = stories.filter(s => s.remaining === null);
    const header = `Спринт «${iteration.name}», команда «${page.team}».`;
    const skippedNote = withoutTasks.length
      ? `\n\nБез задач в спринте, пропущены: ${withoutTasks.map(s => '#' + s.id).join(', ')}`
      : '';

    if (!changes.length) {
      alert(`${header}\nУ всех US Story Points уже равны Remaining Work (US в спринте: ${stories.length}).${skippedNote}`);
      return;
    }

    const lines = changes.map(s => `#${s.id} ${truncate(s.title, 50)}: ${s.storyPoints ?? '—'} → ${s.remaining}`);
    const shown = lines.slice(0, MAX_LINES_IN_DIALOG).join('\n')
      + (lines.length > MAX_LINES_IN_DIALOG ? `\n… и ещё ${lines.length - MAX_LINES_IN_DIALOG}` : '');
    if (!confirm(`${header}\nУстановить Story Points = Remaining Work у ${changes.length} US?\n\n${shown}${skippedNote}`)) return;

    const failed = [];
    for (const story of changes) {
      try {
        await setStoryPoints(page, story.id, story.remaining);
      } catch (e) {
        console.warn(LOG_PREFIX, story.id, e);
        failed.push(`#${story.id}: ${e.message}`);
      }
    }

    const updated = changes.length - failed.length;
    const failedNote = failed.length ? `\n\nНе удалось обновить ${failed.length}:\n${failed.join('\n')}` : '';
    if (confirm(`Обновлено US: ${updated} из ${changes.length}.${failedNote}\n\nПерезагрузить страницу, чтобы увидеть новые значения?`)) {
      location.reload();
    }
  }

  /**
   * Коллекция, проект, команда и путь итерации из адреса страницы спринта:
   * /{коллекция}/{проект}/_sprints/{вкладка}/{команда}/{путь итерации...}
   * Путь итерации может отсутствовать — тогда TFS показывает текущий спринт.
   */
  function sprintPage() {
    const segments = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const i = segments.indexOf('_sprints');
    if (i < 2 || !segments[i + 2]) {
      throw new Error('откройте страницу спринта команды (Boards → Sprints).');
    }
    return {
      collection: segments[0],
      project: segments[i - 1],
      team: segments[i + 2],
      iterationPath: segments.slice(i + 3).join('\\'),
    };
  }

  /** Адрес REST API уровня команды. */
  function teamApi(page, path) {
    return `/${enc(page.collection)}/${enc(page.project)}/${enc(page.team)}/_apis/${path}`;
  }

  /** Итерация команды, которую показывает страница; без пути в адресе — текущая. */
  async function findIteration(page) {
    const { value: iterations = [] } = await getJson(teamApi(page, 'work/teamsettings/iterations?api-version=6.0'));
    const path = page.iterationPath.toLowerCase();
    const iteration = path
      ? iterations.find(it => it.path.toLowerCase() === path)
        || iterations.find(it => it.path.toLowerCase().endsWith('\\' + path))
      : iterations.find(it => it.attributes?.timeFrame === 'current');
    if (!iteration) throw new Error(`не найдена итерация «${page.iterationPath || 'текущая'}» у команды «${page.team}».`);
    return iteration;
  }

  /**
   * US спринта с текущими Story Points и Remaining Work.
   * Состав спринта берётся тем же API, что и доска задач: элементы бэклога итерации и их дочерние задачи.
   * @returns {Promise<{id: number, title: string, storyPoints: number|null, remaining: number|null}[]>}
   *   remaining = null — у US нет задач в спринте.
   */
  async function storiesWithRemainingWork(page, iteration) {
    const { workItemRelations: relations = [] } = await getJson(
      teamApi(page, `work/teamsettings/iterations/${iteration.id}/workitems?api-version=6.0-preview.1`));

    const childrenOf = new Map();
    const backlogIds = [];
    for (const r of relations) {
      if (!r.rel && r.target) backlogIds.push(r.target.id);
      if (r.rel === CHILD_LINK && r.source && r.target) {
        if (!childrenOf.has(r.source.id)) childrenOf.set(r.source.id, []);
        childrenOf.get(r.source.id).push(r.target.id);
      }
    }

    const allIds = [...new Set([...backlogIds, ...[...childrenOf.values()].flat()])];
    const items = await fetchWorkItems(page, allIds,
      ['System.WorkItemType', 'System.Title', STORY_POINTS, REMAINING_WORK]);

    return backlogIds
      .map(id => items.get(id))
      .filter(item => item?.fields['System.WorkItemType'] === STORY_TYPE)
      .map(item => {
        const children = (childrenOf.get(item.id) || []).map(id => items.get(id)).filter(Boolean);
        const remaining = children.length
          ? round(children.reduce((sum, c) => sum + (c.fields[REMAINING_WORK] || 0), 0))
          : null;
        return {
          id: item.id,
          title: item.fields['System.Title'] || '',
          storyPoints: item.fields[STORY_POINTS] ?? null,
          remaining,
        };
      });
  }

  /** Поля задач пачками по MAX_IDS_PER_REQUEST. @returns {Promise<Map<number, object>>} */
  async function fetchWorkItems(page, ids, fields) {
    const result = new Map();
    for (let i = 0; i < ids.length; i += MAX_IDS_PER_REQUEST) {
      const chunk = ids.slice(i, i + MAX_IDS_PER_REQUEST);
      const url = `/${enc(page.collection)}/_apis/wit/workitems?ids=${chunk.join(',')}`
        + `&fields=${fields.join(',')}&errorPolicy=omit&api-version=6.0`;
      const { value = [] } = await getJson(url);
      value.filter(Boolean).forEach(w => result.set(w.id, w));
    }
    return result;
  }

  async function setStoryPoints(page, id, value) {
    const response = await fetch(`/${enc(page.collection)}/_apis/wit/workitems/${id}?api-version=6.0`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json-patch+json', 'X-TFS-FedAuthRedirect': 'Suppress' },
      body: JSON.stringify([{ op: 'add', path: `/fields/${STORY_POINTS}`, value }]),
    });
    if (!response.ok) throw new Error(await errorMessage(response));
  }

  async function getJson(url) {
    const response = await fetch(url, { headers: { 'X-TFS-FedAuthRedirect': 'Suppress' } });
    if (!response.ok) throw new Error(await errorMessage(response));
    return response.json();
  }

  async function errorMessage(response) {
    try {
      return (await response.json()).message || `HTTP ${response.status}`;
    } catch {
      return `HTTP ${response.status}`;
    }
  }

  function enc(s) { return encodeURIComponent(s); }
  function round(n) { return Math.round(n * 100) / 100; }
  function truncate(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
})();
