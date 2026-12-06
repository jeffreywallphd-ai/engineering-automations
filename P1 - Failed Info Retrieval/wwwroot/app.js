const $ = (selector, root = document) => root.querySelector(selector);
const loginScreen = $('#loginScreen');
const appShell = $('#appShell');
const loginForm = $('#loginForm');
const searchInput = $('#searchInput');
const resultsList = $('#resultsList');
const summaryBody = $('#summaryBody');
const historyList = $('#historyList');
const modal = $('#documentModal');
let currentUser = null;
let currentResults = [];
let sortNewestFirst = true;
let toastTimer;

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    ...options
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

function text(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value ?? '';
  return node;
}

function showLogin() {
  appShell.classList.add('hidden');
  loginScreen.classList.remove('hidden');
  $('#password').value = '';
}

function showApp(user) {
  currentUser = user;
  loginScreen.classList.add('hidden');
  appShell.classList.remove('hidden');
  $('#userName').textContent = user.username;
  $('#userRole').textContent = user.role;
  $('#userAvatar').textContent = user.username.slice(0, 1).toUpperCase();
  runSearch('', false);
  loadHistory();
}

function renderResults(records) {
  currentResults = [...records];
  if (sortNewestFirst) currentResults.sort((a, b) => b.date.localeCompare(a.date));
  resultsList.replaceChildren();
  $('#recordCount').textContent = String(records.length);
  $('#resultCount').textContent = `${records.length} ${records.length === 1 ? 'record' : 'records'}`;
  $('#resultsTitle').textContent = searchInput.value.trim() ? 'Matching engineering records' : 'Recent engineering records';
  $('#resultsSubtitle').textContent = searchInput.value.trim()
    ? 'Relevant records and their original source documents'
    : 'Search synthetic reports and linked source documents';

  const empty = records.length === 0;
  $('#emptyState').classList.toggle('hidden', !empty);
  if (empty) return;

  for (const record of currentResults) resultsList.append(makeRecordCard(record));
}

function makeRecordCard(record) {
  const card = document.createElement('article');
  card.className = 'record-card';

  const top = document.createElement('div');
  top.className = 'record-top';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'record-title-wrap';
  titleWrap.append(text('h3', record.product, 'record-title'));
  titleWrap.append(text('p', `${record.component} · ${record.partNumber}`, 'record-part'));
  top.append(titleWrap, text('time', formatDate(record.date), 'record-date'));
  card.append(top);

  card.append(text('p', record.failureDescription, 'record-description'));
  const tags = document.createElement('div');
  tags.className = 'record-meta';
  tags.append(text('span', record.id, 'tag'));
  tags.append(text('span', 'SYNTHETIC', 'tag synthetic-tag'));
  tags.append(text('span', record.component, 'tag product-tag'));
  card.append(tags);

  const bottom = document.createElement('div');
  bottom.className = 'record-bottom';
  const docs = document.createElement('div');
  docs.className = 'document-links';
  for (const sourceDoc of record.documents) {
    const link = document.createElement('button');
    link.className = 'doc-link';
    link.type = 'button';
    link.append(text('span', '▤', 'doc-link-icon'), text('span', sourceDoc.category));
    link.title = `${sourceDoc.title} — ${sourceDoc.description}`;
    link.addEventListener('click', () => openDocument(sourceDoc.id));
    docs.append(link);
  }
  const detailsButton = document.createElement('button');
  detailsButton.className = 'analysis-link';
  detailsButton.type = 'button';
  detailsButton.textContent = 'Record details +';
  bottom.append(docs, detailsButton);
  card.append(bottom);

  const detail = document.createElement('div');
  detail.className = 'record-detail hidden';
  addDetail(detail, 'Recorded analysis', record.analysis);
  addDetail(detail, 'Test results', record.testResults);
  card.append(detail);
  detailsButton.addEventListener('click', () => {
    const opening = detail.classList.contains('hidden');
    detail.classList.toggle('hidden', !opening);
    detailsButton.textContent = opening ? 'Hide details −' : 'Record details +';
  });
  return card;
}

function addDetail(parent, heading, value) {
  const row = document.createElement('div');
  row.className = 'detail-row';
  row.append(text('strong', heading), text('p', value));
  parent.append(row);
}

function formatDate(value) {
  const date = new Date(`${value}T00:00:00`);
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

async function runSearch(query = searchInput.value.trim(), focusInput = false) {
  if (focusInput) searchInput.focus();
  searchInput.value = query;
  resultsList.innerHTML = '<div class="loading-state"><span class="loader"></span> Searching accessible records…</div>';
  $('#emptyState').classList.add('hidden');
  try {
    const result = await api(`/api/search?q=${encodeURIComponent(query)}`);
    renderResults(result.results);
    renderSummary(result.summary);
    if (query.trim()) loadHistory();
  } catch (error) {
    if (error.message.includes('Sign in')) return showLogin();
    resultsList.replaceChildren(text('div', error.message, 'loading-state'));
    showToast(error.message);
  }
}

function renderSummary(statements) {
  summaryBody.replaceChildren();
  if (!statements.length) {
    const placeholder = document.createElement('div');
    placeholder.className = 'summary-placeholder';
    placeholder.append(text('span', '✳', 'placeholder-spark'));
    placeholder.append(text('p', 'No source-linked statements for this search.'));
    summaryBody.append(placeholder);
    return;
  }

  for (const statement of statements) {
    const item = document.createElement('div');
    item.className = 'summary-statement';
    item.append(text('p', statement.text));
    for (const source of statement.sources) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'summary-source';
      link.textContent = `↗ ${source.id}`;
      link.title = source.title;
      link.addEventListener('click', () => openDocument(source.id));
      item.append(link);
    }
    summaryBody.append(item);
  }
}

async function loadHistory() {
  try {
    const { history } = await api('/api/history');
    historyList.replaceChildren();
    if (!history.length) {
      historyList.append(text('div', 'Your searches will appear here.', 'history-empty'));
      return;
    }
    for (const item of history.slice(0, 4)) {
      const row = document.createElement('button');
      row.className = 'history-row';
      row.type = 'button';
      row.append(
        text('span', '◷', 'history-clock'),
        text('span', item.query, 'history-query'),
        text('span', `${item.resultCount} found`, 'history-count')
      );
      row.addEventListener('click', () => runSearch(item.query));
      historyList.append(row);
    }
  } catch (error) {
    historyList.replaceChildren(text('div', error.message, 'history-empty'));
  }
}

async function openDocument(id) {
  modal.classList.remove('hidden');
  $('#modalContent').replaceChildren(text('span', 'Loading source…', 'loading-state'));
  try {
    const sourceDoc = await api(`/api/documents/${encodeURIComponent(id)}`);
    const content = $('#modalContent');
    content.replaceChildren();
    content.append(text('h2', sourceDoc.title));
    const subtitle = document.createElement('div');
    subtitle.className = 'modal-subtitle';
    subtitle.append(
      text('span', sourceDoc.category, 'tag'),
      text('span', sourceDoc.recordId),
      text('span', '·'),
      text('span', sourceDoc.label, 'tag synthetic-tag')
    );
    content.append(subtitle);
    content.append(text('p', sourceDoc.description, 'modal-description'));
    content.append(text('div', sourceDoc.body, 'document-body'));
  } catch (error) {
    $('#modalContent').replaceChildren(text('p', error.message, 'modal-description'));
  }
}

function closeModal() {
  modal.classList.add('hidden');
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

async function initialize() {
  try {
    const user = await api('/api/me');
    if (!user.authenticated) return showLogin();
    showApp(user);
  } catch (error) {
    showLogin();
    $('#loginError').textContent = `Could not connect to the local service: ${error.message}`;
  }
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  $('#loginError').textContent = '';
  const button = $('button[type="submit"]', loginForm);
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const user = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#username').value,
        password: $('#password').value
      })
    });
    showApp(user);
  } catch (error) {
    $('#loginError').textContent = error.message;
  } finally {
    button.disabled = false;
    button.replaceChildren(document.createTextNode('Sign in '), text('span', '→'));
  }
});

$('#logoutButton').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST', body: '{}' });
    showLogin();
  } catch (error) {
    showToast(`Could not sign out: ${error.message}`);
  }
});
$('#searchButton').addEventListener('click', () => runSearch());
searchInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') runSearch();
});
$('#clearSearchButton').addEventListener('click', () => runSearch(''));
$('#sortButton').addEventListener('click', () => {
  sortNewestFirst = !sortNewestFirst;
  $('#sortButton').innerHTML = sortNewestFirst ? '↓ <span>Newest</span>' : '↑ <span>Oldest</span>';
  renderResults(currentResults);
});
$('#closeModalButton').addEventListener('click', closeModal);
$('#doneModalButton').addEventListener('click', closeModal);
modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeModal();
  if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    event.preventDefault();
    searchInput.focus();
  }
});
$('#menuButton').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#aboutButton').addEventListener('click', () => showToast('Local prototype · synthetic records · no external AI calls.'));
document.querySelectorAll('[data-query]').forEach(button => {
  button.addEventListener('click', () => {
    runSearch(button.dataset.query);
    $('#sidebar').classList.remove('open');
  });
});
document.querySelectorAll('[data-nav]').forEach(button => {
  button.addEventListener('click', () => {
    const history = button.dataset.nav === 'history';
    $('#breadcrumbCurrent').textContent = history ? 'Search history' : 'Search records';
    $('#sidebar').classList.remove('open');
    if (history) {
      loadHistory();
      $('.history-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      searchInput.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
});

initialize();
