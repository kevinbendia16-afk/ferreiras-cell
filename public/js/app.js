document.addEventListener('DOMContentLoaded', function() {
  applyTheme(localStorage.getItem('theme') || 'dark');
  updateActiveNav();
  initSPA();
});

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', next);
  applyTheme(next);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  var icon = document.getElementById('themeIcon');
  if (icon) icon.className = theme === 'dark' ? 'bi bi-moon-fill' : 'bi bi-sun-fill';
}

function updateActiveNav() {
  const path = '/' + location.pathname.split('/')[1];
  document.querySelectorAll('.navbar .nav-link').forEach(link => {
    link.classList.remove('active');
    const href = link.getAttribute('href');
    if (!href || href === '#') return;
    if (href === path || (path !== '/' && href.startsWith(path))) link.classList.add('active');
  });
}

const pageCache = {};
const prefetchCache = {};
let prefetchTimer = null;

function isSPALink(href) {
  return href && href.startsWith('/') && !href.includes('/pdf') && !href.includes('/backup')
    && !href.includes('/logout') && href !== '#';
}

function initSPA() {
  // Prefetch on hover
  document.addEventListener('mouseenter', function(e) {
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!isSPALink(href) || link.getAttribute('target') === '_blank') return;
    if (pageCache[href] || prefetchCache[href]) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      prefetchCache[href] = fetch(href, { headers: { 'X-SPA': '1' } })
        .then(r => r.ok ? r.text() : null)
        .catch(() => null);
    }, 50);
  }, true);

  // Click handler
  document.addEventListener('click', function(e) {
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!isSPALink(href) || link.getAttribute('target') === '_blank'
      || link.getAttribute('download') !== null
      || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    navigateSPA(href);
  });

  // GET form handler
  document.addEventListener('submit', function(e) {
    const form = e.target;
    if (form.method.toUpperCase() === 'GET' && !form.action.includes('/login')) {
      e.preventDefault();
      const url = new URL(form.action || location.href);
      new FormData(form).forEach((v, k) => { if (v) url.searchParams.set(k, v); });
      navigateSPA(url.pathname + url.search);
    }
  });

  window.addEventListener('popstate', function() {
    navigateSPA(location.pathname + location.search, true);
  });
}

async function navigateSPA(url, isPopState) {
  const content = document.getElementById('spa-content');
  if (!content) { location.href = url; return; }

  // Show loading bar instantly
  showLoading();

  // Fade out fast
  content.style.opacity = '0.3';

  try {
    let html;
    // Check cache first (instant)
    if (pageCache[url]) {
      html = pageCache[url];
    } else if (prefetchCache[url]) {
      html = await prefetchCache[url];
      delete prefetchCache[url];
    } else {
      const res = await fetch(url, { headers: { 'X-SPA': '1' } });
      if (res.redirected) { location.href = res.url; return; }
      if (!res.ok) { location.href = url; return; }
      html = await res.text();
    }

    if (!html) { location.href = url; return; }

    // Cache this page (keep last 20)
    const keys = Object.keys(pageCache);
    if (keys.length > 20) delete pageCache[keys[0]];
    pageCache[url] = html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const newContent = doc.getElementById('spa-content');

    if (!newContent) { location.href = url; return; }

    content.innerHTML = newContent.innerHTML;

    const newTitle = doc.querySelector('title');
    if (newTitle) document.title = newTitle.textContent;

    if (!isPopState) history.pushState(null, '', url);
    updateActiveNav();

    // Re-execute inline scripts
    content.querySelectorAll('script').forEach(old => {
      const s = document.createElement('script');
      if (old.src) s.src = old.src; else s.textContent = old.textContent;
      old.replaceWith(s);
    });

    content.style.opacity = '1';
    window.scrollTo({ top: 0 });
    hideLoading();

  } catch (err) {
    hideLoading();
    location.href = url;
  }
}

function showLoading() {
  let bar = document.getElementById('spa-loading');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'spa-loading';
    bar.style.cssText = 'position:fixed;top:0;left:0;height:3px;background:var(--accent);z-index:9999;transition:width 0.3s ease;width:0;';
    document.body.appendChild(bar);
  }
  bar.style.display = 'block';
  bar.style.width = '0';
  requestAnimationFrame(() => { bar.style.width = '70%'; });
}

function hideLoading() {
  const bar = document.getElementById('spa-loading');
  if (bar) {
    bar.style.width = '100%';
    setTimeout(() => { bar.style.display = 'none'; bar.style.width = '0'; }, 200);
  }
}
