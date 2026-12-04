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
  if (icon) {
    icon.className = theme === 'dark' ? 'bi bi-moon-fill' : 'bi bi-sun-fill';
  }
}

function updateActiveNav() {
  const path = '/' + location.pathname.split('/')[1];
  document.querySelectorAll('.navbar .nav-link').forEach(link => {
    link.classList.remove('active');
    const href = link.getAttribute('href');
    if (href && href === path) link.classList.add('active');
    if (href && path !== '/' && href.startsWith(path) && href !== '#') link.classList.add('active');
  });
}

function initSPA() {
  document.addEventListener('click', function(e) {
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href || href === '#' || href.startsWith('http') || href.startsWith('javascript:')
      || href.includes('/pdf') || href.includes('/backup') || href.includes('/logout')
      || link.getAttribute('target') === '_blank'
      || link.getAttribute('download') !== null
      || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!href.startsWith('/')) return;
    e.preventDefault();
    navigateSPA(href);
  });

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

  content.style.opacity = '0';
  content.style.transform = 'translateY(8px)';

  try {
    const res = await fetch(url, { headers: { 'X-SPA': '1' } });
    if (res.redirected) { location.href = res.url; return; }
    if (!res.ok) { location.href = url; return; }
    const html = await res.text();

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const newContent = doc.getElementById('spa-content');

    if (!newContent) { location.href = url; return; }

    await new Promise(r => setTimeout(r, 150));

    content.innerHTML = newContent.innerHTML;

    const newTitle = doc.querySelector('title');
    if (newTitle) document.title = newTitle.textContent;

    if (!isPopState) history.pushState(null, '', url);

    updateActiveNav();

    const scripts = content.querySelectorAll('script');
    scripts.forEach(old => {
      const s = document.createElement('script');
      if (old.src) { s.src = old.src; } else { s.textContent = old.textContent; }
      old.replaceWith(s);
    });

    content.style.opacity = '1';
    content.style.transform = 'translateY(0)';
    window.scrollTo({ top: 0, behavior: 'smooth' });

  } catch (err) {
    location.href = url;
  }
}
