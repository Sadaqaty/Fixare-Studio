/**
 * Fixare Studio — blog renderer (blog/index.html + blog/post.html).
 *
 * Posts live in Supabase (`blog_posts`) and are composed in the admin panel.
 * The panel renders markdown to HTML once at save time, so this file only
 * has to fetch published rows and inject `content_html` — no markdown lib,
 * no build step (GitHub Pages deploys the static files as-is).
 *
 * Published posts are ALSO written out as static files at
 * `blog/<slug>.html` by the `blog-sync` edge function, so a shared link
 * carries that post's own title, Open Graph image and article body in the
 * HTML response. This module hydrates those pages (share row only) and
 * falls back to fetching when a page was generated before the post existed.
 *
 * Requires, in order: @supabase/supabase-js (CDN), js/visitor-tracker/
 * supabase-client.js (exposes getVtSupabase()), then this module.
 */

const SITE_ORIGIN = 'https://fixarestudio.com';

function getClient() {
  if (typeof getVtSupabase !== 'function') return null;
  try {
    return getVtSupabase();
  } catch {
    return null;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

function readingTime(post) {
  const words = String(post.content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[#>*_`~[\]()!-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

/**
 * Canonical URL for a post. It points at the generated static file
 * (`blog/<slug>.html`) rather than at `post.html?slug=…`: only the static
 * file carries this post's own <title>, Open Graph tags and article body in
 * the served HTML, which is what link previews and crawlers read — they do
 * not run JavaScript. The page lives next to `post.html` so every relative
 * asset path (`../js/…`, `../css/…`) resolves identically.
 * `post.html?slug=…` keeps working as the dynamic fallback for links
 * shared before static generation existed.
 */
function shareUrl(post) {
  return `${SITE_ORIGIN}/blog/${encodeURIComponent(post.slug)}.html`;
}

/** Relative in-site link to a post's static page (used by the index grid). */
function postHref(post) {
  return `${encodeURIComponent(post.slug)}.html`;
}

function initials(name) {
  return (
    String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2) || '?'
  );
}

function setStatus(message, isError) {
  const el = document.getElementById('blog-status');
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('error');
    return;
  }
  el.hidden = false;
  el.textContent = message;
  el.classList.toggle('error', !!isError);
}

async function fetchPublishedPosts() {
  const client = getClient();
  if (!client) throw new Error('Blog is unavailable right now (no connection).');
  const { data, error } = await client
    .from('blog_posts')
    .select('id, slug, title, excerpt, cover_image, tags, author_name, author_avatar, published_at, content, content_html')
    .eq('status', 'published')
    .order('published_at', { ascending: false });
  if (error) throw new Error(error.message);
  return data || [];
}

/* ------------------------------------------------------------------ */
/* Blog index: card grid                                              */
/* ------------------------------------------------------------------ */

/** Author avatar (snapshot from admin_profiles) or an initials fallback. */
function authorAvatar(post, extraClass) {
  const cls = extraClass ? `author-avatar ${extraClass}` : 'author-avatar';
  if (post.author_avatar) {
    return `<span class="${cls}"><img src="${escapeHtml(post.author_avatar)}" alt="${escapeHtml(post.author_name || '')}" loading="lazy"></span>`;
  }
  return `<span class="${cls}" aria-hidden="true">${escapeHtml(initials(post.author_name))}</span>`;
}

function renderCard(post) {
  const cover = post.cover_image
    ? `<img class="post-cover" src="${escapeHtml(post.cover_image)}" alt="" loading="lazy">`
    : '<div class="no-cover" aria-hidden="true">F.</div>';

  const tags = (post.tags || [])
    .slice(0, 3)
    .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
    .join('');

  return `
    <article class="post-card">
      <a href="${postHref(post)}" aria-label="${escapeHtml(post.title)}">
        ${cover}
      </a>
      <div class="card-body">
        <div class="post-meta">
          ${tags}
          <span>${escapeHtml(formatDate(post.published_at))}</span>
          <span class="meta-sep">&middot;</span>
          <span>${readingTime(post)} min read</span>
        </div>
        <h2 class="card-title">
          <a href="${postHref(post)}">${escapeHtml(post.title)}</a>
        </h2>
        <p class="card-excerpt">${escapeHtml(post.excerpt || '')}</p>
        <div class="card-author">
          ${authorAvatar(post)}
          <span>By ${escapeHtml(post.author_name || 'Fixare Studio')}</span>
        </div>
        <a class="read-link" href="${postHref(post)}">Read article &rarr;</a>
      </div>
    </article>`;
}

async function renderIndex() {
  const grid = document.getElementById('post-grid');
  if (!grid) return;
  try {
    const posts = await fetchPublishedPosts();
    grid.setAttribute('aria-busy', 'false');
    if (!posts.length) {
      grid.innerHTML =
        '<div class="blog-empty"><h2>Nothing published yet</h2><p>New articles from the studio will appear here soon.</p></div>';
      setStatus('');
      return;
    }
    grid.innerHTML = posts.map(renderCard).join('');
    setStatus('');
  } catch (err) {
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = '';
    setStatus(`Could not load posts — ${err.message}`, true);
  }
}

/* ------------------------------------------------------------------ */
/* Post page: article + meta + share                                   */
/* ------------------------------------------------------------------ */

function setMeta(attr, selector, value) {
  const el = document.head.querySelector(selector);
  if (el && value) el.setAttribute(attr, value);
}

function setMetaContent(selector, value) {
  const el = document.head.querySelector(selector);
  if (el && value) el.setAttribute('content', value);
}

function applyPostMeta(post, url) {
  const title = `${post.title} | Fixare Studio Blog`;
  const desc = post.excerpt || 'Article from the Fixare Studio blog.';
  const image = post.cover_image || `${SITE_ORIGIN}/assets/Fixare-Square.png`;

  document.title = title;
  setMeta('href', 'link[rel="canonical"]', url);
  setMetaContent('meta[name="description"]', desc);
  setMetaContent('meta[property="og:type"]', 'article');
  setMetaContent('meta[property="og:url"]', url);
  setMetaContent('meta[property="og:title"]', title);
  setMetaContent('meta[property="og:description"]', desc);
  setMetaContent('meta[property="og:image"]', image);
  setMetaContent('meta[name="twitter:url"]', url);
  setMetaContent('meta[name="twitter:title"]', title);
  setMetaContent('meta[name="twitter:description"]', desc);
  setMetaContent('meta[name="twitter:image"]', image);

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: desc,
    url,
    mainEntityOfPage: url,
    datePublished: post.published_at || undefined,
    dateModified: post.updated_at || undefined,
    author: { '@type': 'Person', name: post.author_name || 'Fixare Studio' },
    publisher: {
      '@type': 'Organization',
      name: 'Fixare Studio',
      url: SITE_ORIGIN + '/',
      logo: { '@type': 'ImageObject', url: `${SITE_ORIGIN}/assets/Fixare-Square.png` },
    },
    image: image,
    inLanguage: 'en',
  };
  let tag = document.getElementById('page-jsonld');
  if (!tag) {
    tag = document.createElement('script');
    tag.type = 'application/ld+json';
    tag.id = 'page-jsonld';
    document.head.appendChild(tag);
  }
  tag.textContent = JSON.stringify(jsonld);
}

function renderShareRow(post, url) {
  const row = document.getElementById('share-row');
  if (!row) return;
  const encoded = encodeURIComponent(url);
  const text = encodeURIComponent(post.title);
  row.innerHTML = `
    <button class="share-btn" type="button" data-share="copy">Copy link</button>
    <a class="share-btn" target="_blank" rel="noopener noreferrer"
       href="https://twitter.com/intent/tweet?url=${encoded}&text=${text}">X / Twitter</a>
    <a class="share-btn" target="_blank" rel="noopener noreferrer"
       href="https://www.facebook.com/sharer/sharer.php?u=${encoded}">Facebook</a>
    <a class="share-btn" target="_blank" rel="noopener noreferrer"
       href="https://www.linkedin.com/sharing/share-offsite/?url=${encoded}">LinkedIn</a>`;

  row.querySelector('[data-share="copy"]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch {
      /* legacy fallback below */
    }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
    }
    btn.textContent = ok ? 'Copied!' : url;
    setTimeout(() => {
      btn.textContent = 'Copy link';
    }, 2000);
  });
}

async function renderPost() {
  const article = document.getElementById('post-article');
  if (!article) return;

  const slug = new URLSearchParams(window.location.search).get('slug');
  if (!slug) {
    setStatus('This link is incomplete — no article was requested.', true);
    return;
  }

  let post;
  try {
    const client = getClient();
    if (!client) throw new Error('no connection');
    const { data, error } = await client
      .from('blog_posts')
      .select('*')
      .eq('slug', slug)
      .eq('status', 'published')
      .maybeSingle();
    if (error) throw new Error(error.message);
    post = data;
  } catch (err) {
    setStatus(`Could not load this article — ${err.message}`, true);
    return;
  }

  if (!post) {
    setStatus('This article does not exist or is no longer published.', true);
    return;
  }

  const url = shareUrl(post);

  document.getElementById('post-meta').innerHTML = `
    ${(post.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
    <span>${escapeHtml(formatDate(post.published_at))}</span>
    <span class="meta-sep">&middot;</span>
    <span>${readingTime(post)} min read</span>`;
  document.getElementById('post-title').textContent = post.title;
  document.getElementById('post-dek').textContent = post.excerpt || '';

  const cover = document.getElementById('post-cover');
  if (post.cover_image) {
    cover.src = post.cover_image;
    cover.alt = post.title;
    cover.hidden = false;
  }

  // content_html is rendered (and HTML-escaped) by the admin panel's
  // markdown pipeline at save time — safe to inject as-is.
  document.getElementById('post-content').innerHTML = post.content_html || '';

  document.getElementById('post-byline').innerHTML = `
    ${authorAvatar(post)}
    <span>Written by <strong>${escapeHtml(post.author_name || 'Fixare Studio')}</strong></span>`;

  renderShareRow(post, url);
  applyPostMeta(post, url);
  article.hidden = false;
  setStatus('');
}

/**
 * Post data baked into a generated static page by the blog-sync edge
 * function. Everything except the article body is included — the body is
 * already in the markup, and duplicating it would double the page weight.
 */
function readStaticPost() {
  const el = document.getElementById('post-data');
  if (!el) return null;
  try {
    const data = JSON.parse(el.textContent);
    return data && data.slug ? data : null;
  } catch {
    return null;
  }
}

const page = document.body.dataset.blogPage;
if (page === 'post') {
  const staticPost = readStaticPost();
  if (staticPost) {
    // Generated page: title, meta tags and article body are already in the
    // HTML, so there is nothing to fetch — only the share row still needs
    // wiring up (and applyPostMeta re-asserts the same values we served).
    const url = shareUrl(staticPost);
    renderShareRow(staticPost, url);
    applyPostMeta(staticPost, url);
    const article = document.getElementById('post-article');
    if (article) article.hidden = false;
    setStatus('');
  } else {
    renderPost();
  }
} else if (page === 'index') {
  renderIndex();
}
