'use strict';

const catalog = {papers:[], collections:[], collection:'', selection:'', sort:'', direction:1, revision:0};
const catalogFields = ['title', 'author', 'year', 'journal', 'doi', 'tags'];
const catalogCollator = new Intl.Collator('zh-CN', {numeric:true, sensitivity:'base'});
const selectedPaper = () => catalog.papers.find(paper => paper.id === catalog.selection);

async function refreshReadingLibrary() {
  const revision = ++catalog.revision;
  try {
    await reading.positionQueue.catch(() => {});
    const {papers, collections} = await call('reading_library');
    if (revision !== catalog.revision) return;
    Object.assign(catalog, {papers, collections});
    if (!collections.some(item => item.id === catalog.collection)) catalog.collection = '';
    drawReadingLibrary();
    drawCatalogDetails();
  } catch (error) { toast(problem(error), true); }
}

function selectCollection(identifier) {
  catalog.collection = identifier;
  if (identifier && !selectedPaper()?.collections.includes(identifier)) catalog.selection = '';
  drawReadingLibrary();
  drawCatalogDetails();
}

function drawReadingLibrary() {
  const collection = catalog.collections.find(item => item.id === catalog.collection);
  const counts = new Map();
  for (const paper of catalog.papers) {
    for (const id of paper.collections) counts.set(id, (counts.get(id) || 0) + 1);
  }
  $('library-collections').replaceChildren(...[{id:'', name:'所有文献'}, ...catalog.collections].map(item => {
    const entry = button(null, () => selectCollection(item.id), 'collection-link');
    entry.append(node('span', item.id ? '▱' : '▤', 'collection-symbol'), node('span', item.name),
      node('small', item.id ? counts.get(item.id) || 0 : catalog.papers.length));
    entry.firstChild.setAttribute('aria-hidden', 'true');
    entry.title = item.name;
    entry.setAttribute('aria-pressed', String(item.id === catalog.collection));
    return entry;
  }));
  $('collection-edit').hidden = !collection;
  $('library-list-title').textContent = collection?.name || '所有文献';
  const query = $('library-filter').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = catalog.papers.filter(paper => {
    if (collection && !paper.collections.includes(collection.id)) return false;
    const index = catalogFields.map(key => paper[key]).join(' ').toLocaleLowerCase();
    return query.every(term => index.includes(term));
  });
  if (catalog.sort) {
    const key = catalog.sort;
    matches.sort((left, right) => catalog.direction * catalogCollator.compare(left[key], right[key]));
  }
  $('library-count').textContent = `${matches.length} 篇`;
  $('library-empty').hidden = Boolean(matches.length);
  $('library-empty').textContent = query.length ? '没有匹配的文献。' : collection ? '这个分类还没有文献。' : '导入 PDF，或打开一篇论文开始阅读。';
  $('library-list').replaceChildren(...matches.map(paper => {
    const row = node('tr');
    row.dataset.paper = paper.id;
    row.setAttribute('aria-selected', String(paper.id === catalog.selection));
    const title = button(paper.title, () => selectCatalogPaper(paper.id), 'catalog-title');
    title.title = paper.title;
    title.addEventListener('keydown', safeCatalogOpen(event => {
      if (event.key === 'Enter') { event.preventDefault(); return openCatalogPaper(paper); }
    }));
    row.addEventListener('click', () => selectCatalogPaper(paper.id));
    row.addEventListener('dblclick', safeCatalogOpen(() => openCatalogPaper(paper)));
    const heading = node('td');
    heading.append(title);
    const author = node('td', paper.author || '—');
    author.title = paper.author;
    row.append(heading, author, node('td', paper.year || '—'));
    return row;
  }));
  for (const item of all('[data-sort]')) {
    const active = item.dataset.sort === catalog.sort;
    item.parentElement.setAttribute('aria-sort', active ? (catalog.direction === 1 ? 'ascending' : 'descending') : 'none');
  }
}

function selectCatalogPaper(identifier) {
  if (catalog.selection === identifier) return;
  catalog.selection = identifier;
  for (const row of all('#library-list tr')) row.setAttribute('aria-selected', String(row.dataset.paper === identifier));
  drawCatalogDetails();
}

function drawCatalogDetails() {
  const paper = selectedPaper();
  $('catalog-empty').hidden = Boolean(paper);
  $('catalog-form').hidden = !paper;
  if (!paper) return;
  $('catalog-read').textContent = `继续阅读 · ${paper.page}/${paper.pages} 页`;
  for (const key of catalogFields) $(`catalog-${key}`).value = paper[key];
  $('catalog-membership').hidden = !catalog.collections.length;
  $('catalog-collection-fields').replaceChildren(...catalog.collections.map(item => {
    const box = node('input');
    box.type = 'checkbox';
    box.value = item.id;
    box.checked = paper.collections.includes(item.id);
    const label = node('label');
    label.append(box, node('span', item.name));
    return label;
  }));
}

async function openCatalogPaper(paper) {
  if (paper && await openPaper(paper.path)) show('reader');
}

function safeCatalogOpen(action) {
  return event => Promise.resolve(action(event)).catch(error => toast(problem(error), true));
}

function editCollection(collection) {
  const dialog = $('collection-dialog');
  dialog.dataset.collection = collection?.id || '';
  $('collection-dialog-title').textContent = collection ? '管理分类' : '新建分类';
  $('collection-name').value = collection?.name || '';
  $('collection-confirmation').hidden = true;
  $('collection-remove').hidden = !collection;
  $('collection-remove').textContent = '移除分类';
  dialog.showModal();
  $('collection-name').select();
}

function initCatalogUi() {
  bind('library-filter', 'input', drawReadingLibrary);
  bind('library-open', 'click', async () => {
    const collection = catalog.collection;
    const files = await call('select_files', true);
    if (!files.length) return;
    const result = await call('import_library', files.map(file => file.path), collection);
    await refreshReadingLibrary();
    const failed = result.failures.length;
    toast(failed ? `已导入 ${result.count} 份。无法打开 ${failed} 份 PDF。` : `已导入 ${result.count} 份 PDF。`, Boolean(failed));
  });
  for (const item of all('[data-sort]')) item.addEventListener('click', () => {
    catalog.direction = catalog.sort === item.dataset.sort ? -catalog.direction : 1;
    catalog.sort = item.dataset.sort;
    drawReadingLibrary();
  });
  bind('catalog-read', 'click', () => openCatalogPaper(selectedPaper()));
  bind('catalog-form', 'submit', async event => {
    event.preventDefault();
    const paper = selectedPaper();
    if (!paper) return;
    const fields = Object.fromEntries(catalogFields.map(key => [key, $(`catalog-${key}`).value]));
    const collections = all('#catalog-collection-fields input:checked').map(box => box.value);
    await call('save_catalog', paper.id, fields, collections);
    await refreshReadingLibrary();
    toast('题录已保存。');
  });
  bind('collection-new', 'click', () => editCollection());
  bind('collection-edit', 'click', () => editCollection(catalog.collections.find(item => item.id === catalog.collection)));
  bind('collection-close', 'click', () => $('collection-dialog').close());
  bind('collection-form', 'submit', async event => {
    event.preventDefault();
    const dialog = $('collection-dialog');
    catalog.collection = await call('save_collection', dialog.dataset.collection, $('collection-name').value);
    catalog.selection = '';
    dialog.close();
    await refreshReadingLibrary();
  });
  bind('collection-remove', 'click', async event => {
    if ($('collection-confirmation').hidden) {
      $('collection-confirmation').hidden = false;
      event.target.textContent = '确认移除';
      return;
    }
    const dialog = $('collection-dialog');
    await call('remove_collection', dialog.dataset.collection);
    dialog.close();
    await refreshReadingLibrary();
  });
}
