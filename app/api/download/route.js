import { NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';

const execFileAsync = promisify(execFile);

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg', 'bmp', 'ico']);

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _;
    })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function unescapeJsonString(str) {
  if (!str) return '';
  return decodeHtmlEntities(
    str
      .replace(/\\\//g, '/')
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  );
}

function getSourceHost(targetUrl) {
  try {
    return new URL(targetUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'Unknown';
  }
}

function deriveImageTitle(imageUrl, fallback = 'Image') {
  try {
    const pathname = new URL(imageUrl).pathname;
    const rawName = decodeURIComponent(pathname.split('/').pop() || '');
    const stripped = rawName.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim();
    return stripped || fallback;
  } catch {
    return fallback;
  }
}

function isImageExt(ext) {
  return Boolean(ext && IMAGE_EXTS.has(ext.toLowerCase()));
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Checks if a URL points directly to an image via Content-Type headers.
 */
async function checkDirectImage(targetUrl, source) {
  const tryInspect = async (method) => {
    const res = await fetch(targetUrl, {
      method,
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (method === 'GET' && res.body) {
      res.body.cancel().catch(() => {});
    }
    return { ok: res.ok, status: res.status, contentType, finalUrl: res.url || targetUrl };
  };

  try {
    let probe = await tryInspect('HEAD');
    if (!probe.ok || !probe.contentType) {
      probe = await tryInspect('GET');
    }

    if (probe.ok && probe.contentType.startsWith('image/')) {
      const title = deriveImageTitle(probe.finalUrl);
      return {
        url: probe.finalUrl,
        title,
        thumbnail: probe.finalUrl,
        source,
        duration: null,
        uploader: '',
        mediaType: 'image',
        images: [{ url: probe.finalUrl, title }],
      };
    }
  } catch {
    // Ignore probe errors and fall through to extractors
  }
  return null;
}

/**
 * Runs yt-dlp to extract JSON metadata for a URL.
 */
async function runYtdlp(targetUrl) {
  const ytdlpBin = path.join(process.cwd(), 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp.exe');
  const args = [
    '--dump-single-json',
    '--no-check-certificates',
    '--no-warnings',
    '--prefer-free-formats',
    targetUrl,
  ];

  const result = await execFileAsync(ytdlpBin, args, {
    maxBuffer: 1024 * 1024 * 50,
    timeout: 60000,
  });

  const rawOutput = result.stdout.replace(/^\uFEFF/, '').trim();
  return JSON.parse(rawOutput);
}

function pickBestThumbnail(info) {
  const thumbs = (info.thumbnails || []).filter((t) => t && isHttpUrl(t.url));
  if (thumbs.length > 0) {
    const sorted = [...thumbs].sort((a, b) => {
      const areaA = (a.width || 0) * (a.height || 0);
      const areaB = (b.width || 0) * (b.height || 0);
      if (areaB !== areaA) return areaB - areaA;
      return (b.preference || 0) - (a.preference || 0);
    });
    return sorted[0].url;
  }
  return isHttpUrl(info.thumbnail) ? info.thumbnail : '';
}

function extractImagesFromYtdlpInfo(info, source) {
  const title = info.title || 'Image';
  const uploader = info.uploader || info.channel || '';
  const images = [];
  const seen = new Set();

  const addImage = (imgUrl, imgTitle) => {
    if (!isHttpUrl(imgUrl) || seen.has(imgUrl)) return;
    seen.add(imgUrl);
    images.push({ url: imgUrl, title: imgTitle || title });
  };

  if (Array.isArray(info.entries)) {
    for (const entry of info.entries) {
      if (!entry) continue;
      if (isImageExt(entry.ext) && isHttpUrl(entry.url)) {
        addImage(entry.url, entry.title || title);
      } else {
        const entryThumb = pickBestThumbnail(entry);
        if (entryThumb) addImage(entryThumb, entry.title || title);
      }
    }
  }

  if (images.length === 0) {
    if (isImageExt(info.ext) && isHttpUrl(info.url)) {
      addImage(info.url, title);
    } else {
      const bestThumb = pickBestThumbnail(info);
      if (bestThumb) addImage(bestThumb, title);
    }
  }

  if (images.length === 0) return null;

  return {
    url: images[0].url,
    title,
    thumbnail: images[0].url,
    source,
    duration: null,
    uploader,
    mediaType: 'image',
    images,
  };
}

function parseAttributes(tag) {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match;
  while ((match = attrRegex.exec(tag)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

/**
 * Extracts a balanced JSON object or array following `"key":` in HTML/JS text.
 * Skips occurrences where the value is null/primitive instead of jumping into unrelated objects.
 */
function extractJsonValueAfterKey(text, key) {
  const token = `"${key}"`;
  let searchFrom = 0;

  while (searchFrom < text.length) {
    const idx = text.indexOf(token, searchFrom);
    if (idx === -1) return null;

    let pos = idx + token.length;
    while (pos < text.length && /\s/.test(text[pos])) pos++;
    if (text[pos] !== ':') {
      searchFrom = idx + token.length;
      continue;
    }

    pos++;
    while (pos < text.length && /\s/.test(text[pos])) pos++;
    const openChar = text[pos];
    if (openChar !== '{' && openChar !== '[') {
      searchFrom = pos + 1;
      continue;
    }

    const closeChar = openChar === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = pos; i < text.length; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === openChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(pos, i + 1));
          } catch {
            break;
          }
        }
      }
    }

    searchFrom = idx + token.length;
  }
  return null;
}

function pickHighestCandidate(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  const valid = candidates.filter((c) => c && isHttpUrl(c.url));
  if (valid.length === 0) return '';
  valid.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
  return valid[0].url;
}

function pickHighestFromSrcset(srcset) {
  if (!srcset) return '';
  const entries = srcset
    .split(',')
    .map((part) => {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0] || '';
      const widthMatch = (tokens[1] || '').match(/^(\d+)w$/i);
      return { url, width: widthMatch ? parseInt(widthMatch[1], 10) : 0 };
    })
    .filter((e) => isHttpUrl(e.url));

  if (entries.length === 0) return '';
  entries.sort((a, b) => b.width - a.width);
  return entries[0].url;
}

function collectInstagramMediaFromNode(node, addImage) {
  if (!node || typeof node !== 'object') return;

  // Carousel (GraphQL sidecar)
  const sidecarEdges = node.edge_sidecar_to_children?.edges;
  if (Array.isArray(sidecarEdges) && sidecarEdges.length > 0) {
    for (const edge of sidecarEdges) {
      collectInstagramMediaFromNode(edge?.node, addImage);
    }
    return;
  }

  // Carousel (REST / xdt_api v1 format)
  if (Array.isArray(node.carousel_media) && node.carousel_media.length > 0) {
    for (const item of node.carousel_media) {
      collectInstagramMediaFromNode(item, addImage);
    }
    return;
  }

  // Single image (REST / xdt_api v1 format)
  const v2Url = pickHighestCandidate(node.image_versions2?.candidates);
  if (v2Url) {
    addImage(v2Url);
    return;
  }

  // Single image (GraphQL format)
  const resUrl = pickHighestCandidate(node.display_resources);
  if (resUrl) {
    addImage(resUrl);
    return;
  }

  if (isHttpUrl(node.display_url)) {
    addImage(node.display_url);
  }
}

async function fetchInstagramGraphql(shortcode) {
  try {
    const body = new URLSearchParams({
      variables: JSON.stringify({ shortcode }),
      doc_id: '8845758582119845',
    });

    const res = await fetch('https://www.instagram.com/graphql/query', {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_HEADERS['User-Agent'],
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-IG-App-ID': '936619743392459',
        'X-FB-LSD': 'AVqbxe3J_YA',
        'X-ASBD-ID': '129477',
        'Sec-Fetch-Site': 'same-origin',
        Referer: `https://www.instagram.com/p/${shortcode}/`,
      },
      body: body.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) return null;
    const json = await res.json();
    return json?.data?.xdt_shortcode_media || json?.data?.shortcode_media || null;
  } catch {
    return null;
  }
}

async function resolveInstagramShareUrl(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (!parsed.pathname.startsWith('/share/')) return targetUrl;
    const res = await fetch(targetUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    return res.url || targetUrl;
  } catch {
    return targetUrl;
  }
}

/**
 * Extracts full-resolution uncropped images (including carousels) from an Instagram post URL.
 */
async function extractInstagramImages(targetUrl, source) {
  try {
    const resolvedUrl = await resolveInstagramShareUrl(targetUrl);
    const parsed = new URL(resolvedUrl);
    if (!parsed.hostname.includes('instagram.com')) return null;

    const match = parsed.pathname.match(/\/(?:[a-zA-Z0-9_.]+\/)?(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
    if (!match) return null;

    const [, kind, shortcode] = match;

    const buildInstagramResponse = (images, title, uploader) => {
      const cleanTitle =
        title && !/^instagram$/i.test(title)
          ? title
          : uploader
            ? `Instagram post by ${uploader}`
            : `Instagram Photo (${shortcode})`;
      const formattedImages = images.map((imgUrl, idx) => ({
        url: imgUrl,
        title: images.length > 1 ? `${cleanTitle} (${idx + 1})` : cleanTitle,
      }));
      return {
        url: formattedImages[0].url,
        title: cleanTitle,
        thumbnail: formattedImages[0].url,
        source,
        duration: null,
        uploader,
        mediaType: 'image',
        images: formattedImages,
      };
    };

    const extractMediaFromNode = (mediaNode) => {
      if (!mediaNode || typeof mediaNode !== 'object') return null;
      const images = [];
      const seen = new Set();
      const addImage = (rawUrl) => {
        const clean = unescapeJsonString(rawUrl);
        if (!isHttpUrl(clean) || seen.has(clean)) return;
        seen.add(clean);
        images.push(clean);
      };

      collectInstagramMediaFromNode(mediaNode, addImage);
      if (images.length === 0) return null;

      const ownerUser = mediaNode.owner?.username || mediaNode.user?.username || '';
      const ownerName = mediaNode.owner?.full_name || mediaNode.user?.full_name || '';
      const uploader = ownerUser ? `@${ownerUser}` : ownerName;
      const captionText =
        mediaNode.edge_media_to_caption?.edges?.[0]?.node?.text ||
        mediaNode.caption?.text ||
        '';
      const title = captionText ? captionText.split('\n')[0].slice(0, 100) : '';
      return buildInstagramResponse(images, title, uploader);
    };

    // 1. Try Instagram GraphQL query first (returns full uncropped carousel slides)
    const gqlMedia = await fetchInstagramGraphql(shortcode);
    const gqlExtracted = extractMediaFromNode(gqlMedia);
    if (gqlExtracted) return gqlExtracted;

    // 2. Fallback to embed endpoints and main post page
    const candidateUrls = [
      `https://www.instagram.com/${kind}/${shortcode}/embed/captioned/`,
      `https://www.instagram.com/${kind}/${shortcode}/embed/`,
      resolvedUrl,
    ];

    for (const pageUrl of candidateUrls) {
      try {
        const res = await fetch(pageUrl, {
          headers: BROWSER_HEADERS,
          redirect: 'follow',
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) continue;

        const html = await res.text();
        const images = [];
        const seen = new Set();

        const addImage = (rawUrl) => {
          const clean = unescapeJsonString(rawUrl);
          if (!isHttpUrl(clean) || seen.has(clean)) return;
          seen.add(clean);
          images.push(clean);
        };

        // Unescape all contextJSON / embedded JSON strings if present
        let searchText = html;
        const contextMatches = [...html.matchAll(/"contextJSON"\s*:\s*"((?:\\.|[^"\\])*)"/g)];
        if (contextMatches.length > 0) {
          const decodedParts = [];
          for (const m of contextMatches) {
            try {
              decodedParts.push(JSON.parse(`"${m[1]}"`));
            } catch {
              // Ignore malformed string literal
            }
          }
          if (decodedParts.length > 0) {
            searchText = `${decodedParts.join('\n')}\n${html}`;
          }
        }

        const gqlData = extractJsonValueAfterKey(searchText, 'gql_data');
        const candidateNode =
          gqlData?.shortcode_media ||
          gqlData?.media ||
          extractJsonValueAfterKey(searchText, 'xdt_shortcode_media') ||
          extractJsonValueAfterKey(searchText, 'shortcode_media') ||
          extractJsonValueAfterKey(searchText, 'xdt_api__v1__media__shortcode__web_info') ||
          extractJsonValueAfterKey(searchText, 'media');

        const mediaNode = Array.isArray(candidateNode?.items) ? candidateNode.items[0] : candidateNode;
        const nodeExtracted = extractMediaFromNode(mediaNode);
        if (nodeExtracted) return nodeExtracted;

        // Direct carousel key extraction in case outer wrapper name changed
        const sidecar = extractJsonValueAfterKey(searchText, 'edge_sidecar_to_children');
        if (sidecar) {
          collectInstagramMediaFromNode({ edge_sidecar_to_children: sidecar }, addImage);
        }
        if (images.length === 0) {
          const carousel = extractJsonValueAfterKey(searchText, 'carousel_media');
          if (Array.isArray(carousel)) {
            collectInstagramMediaFromNode({ carousel_media: carousel }, addImage);
          }
        }

        // Fallback to EmbeddedMediaImage or post media <img> tags inside /embed/captioned/
        if (images.length === 0) {
          const imgTags = html.match(/<img\b[^>]*>/gi) || [];
          for (const tag of imgTags) {
            const attrs = parseAttributes(tag);
            const cls = (attrs.class || '').toLowerCase();
            const src = pickHighestFromSrcset(attrs.srcset) || attrs.src || '';
            if (!src) continue;
            if (cls.includes('embeddedmediaimage')) {
              addImage(src);
            }
          }
          if (images.length === 0) {
            for (const tag of imgTags) {
              const attrs = parseAttributes(tag);
              const cls = (attrs.class || '').toLowerCase();
              const src = pickHighestFromSrcset(attrs.srcset) || attrs.src || '';
              if (!src || !src.includes('cdninstagram.com')) continue;
              if (
                cls.includes('avatar') ||
                /t51\.2885-19|s150x150|s100x100|p50x50|profile_pic/i.test(src)
              ) {
                continue;
              }
              addImage(src);
            }
          }
        }

        if (images.length === 0) {
          console.warn(`[IG extract] No media found at ${pageUrl} (status ${res.status}, len ${html.length})`);
          continue;
        }

        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';
        return buildInstagramResponse(images, title, '');
      } catch {
        // Try next Instagram endpoint
      }
    }
  } catch {
    // Fall through
  }
  return null;
}

/**
 * Extracts multi-photo tweet images via Twitter's public syndication endpoint.
 */
async function extractTwitterImages(targetUrl, source) {
  try {
    const parsed = new URL(targetUrl);
    if (!parsed.hostname.includes('twitter.com') && !parsed.hostname.includes('x.com')) {
      return null;
    }

    const match = parsed.pathname.match(/\/status\/(\d+)/);
    if (!match) return null;

    const tweetId = match[1];
    const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en`, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;

    const data = await res.json();
    const images = [];
    const seen = new Set();

    const addImage = (imgUrl) => {
      if (!isHttpUrl(imgUrl) || seen.has(imgUrl)) return;
      seen.add(imgUrl);
      images.push(imgUrl);
    };

    if (Array.isArray(data.photos)) {
      for (const photo of data.photos) {
        if (photo?.url) addImage(photo.url);
      }
    }
    if (images.length === 0 && Array.isArray(data.mediaDetails)) {
      for (const media of data.mediaDetails) {
        if (media?.type === 'photo' && media?.media_url_https) {
          addImage(media.media_url_https);
        }
      }
    }

    if (images.length === 0) return null;

    const uploader = data.user?.screen_name ? `@${data.user.screen_name}` : data.user?.name || '';
    const rawText = (data.text || '').replace(/https:\/\/t\.co\/\S+/g, '').trim();
    const title = rawText.slice(0, 100) || (uploader ? `Post by ${uploader}` : `Tweet ${tweetId}`);

    const formattedImages = images.map((imgUrl, idx) => ({
      url: imgUrl,
      title: images.length > 1 ? `${title} (${idx + 1})` : title,
    }));

    return {
      url: formattedImages[0].url,
      title,
      thumbnail: formattedImages[0].url,
      source,
      duration: null,
      uploader,
      mediaType: 'image',
      images: formattedImages,
    };
  } catch {
    return null;
  }
}

/**
 * Extracts Reddit post / gallery images via Reddit's public JSON endpoint.
 */
async function extractRedditImages(targetUrl, source) {
  try {
    const parsed = new URL(targetUrl);
    if (!parsed.hostname.includes('reddit.com') || !parsed.pathname.includes('/comments/')) {
      return null;
    }

    const jsonUrl = `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}.json`;
    const res = await fetch(jsonUrl, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;

    const data = await res.json();
    const post = data?.[0]?.data?.children?.[0]?.data;
    if (!post) return null;

    const title = decodeHtmlEntities(post.title || 'Reddit Image');
    const uploader = post.author ? `u/${post.author}` : '';
    const images = [];
    const seen = new Set();

    const addImage = (imgUrl) => {
      const clean = decodeHtmlEntities(imgUrl);
      if (!isHttpUrl(clean) || seen.has(clean)) return;
      seen.add(clean);
      images.push({ url: clean, title: `${title}${images.length > 0 ? ` (${images.length + 1})` : ''}` });
    };

    if (post.is_gallery && post.media_metadata) {
      const order = post.gallery_data?.items?.map((item) => item.media_id) || Object.keys(post.media_metadata);
      for (const id of order) {
        const meta = post.media_metadata[id];
        const candidate = meta?.s?.u || meta?.s?.gif;
        if (candidate) addImage(candidate);
      }
    }

    if (images.length === 0 && post.url_overridden_by_dest) {
      const dest = post.url_overridden_by_dest;
      if (/\.(jpg|jpeg|png|webp|gif|avif)(\?.*)?$/i.test(dest)) {
        addImage(dest);
      }
    }

    if (images.length === 0 && post.preview?.images?.length) {
      for (const img of post.preview.images) {
        if (img?.source?.url) addImage(img.source.url);
      }
    }

    if (images.length === 0) return null;

    return {
      url: images[0].url,
      title,
      thumbnail: images[0].url,
      source,
      duration: null,
      uploader,
      mediaType: 'image',
      images,
    };
  } catch {
    return null;
  }
}

function parseHtmlForImages(html, baseUrl, source) {
  let title = '';
  const metaImages = [];
  const bodyImages = [];
  const seen = new Set();

  const resolveAndAdd = (rawUrl, targetList) => {
    if (!rawUrl || rawUrl.startsWith('data:')) return;
    try {
      const resolved = new URL(decodeHtmlEntities(rawUrl.trim()), baseUrl).href;
      if (!isHttpUrl(resolved) || seen.has(resolved)) return;
      seen.add(resolved);
      targetList.push(resolved);
    } catch {
      // Ignore malformed image URLs
    }
  };

  // Extract <meta> tags (og:image, twitter:image, og:title)
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const attrs = parseAttributes(tag);
    const key = (attrs.property || attrs.name || '').toLowerCase();
    const content = attrs.content || '';
    if (!content) continue;

    if ((key === 'og:title' || key === 'twitter:title') && !title) {
      title = content.trim();
    } else if (
      key === 'og:image:secure_url' ||
      key === 'og:image' ||
      key === 'og:image:url' ||
      key === 'twitter:image:src' ||
      key === 'twitter:image'
    ) {
      resolveAndAdd(content, metaImages);
    }
  }

  // Fallback <title>
  if (!title) {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      title = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();
    }
  }

  // Extract <link rel="image_src">
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const attrs = parseAttributes(tag);
    if ((attrs.rel || '').toLowerCase() === 'image_src' && attrs.href) {
      resolveAndAdd(attrs.href, metaImages);
    }
  }

  const hostLower = source.toLowerCase();
  const isSocialHost =
    hostLower.includes('instagram.com') ||
    hostLower.includes('twitter.com') ||
    hostLower.includes('x.com') ||
    hostLower.includes('facebook.com');

  // Skip generic <img> scraping on social hosts when metaImages already exist to avoid avatars/suggested posts
  if (!(isSocialHost && metaImages.length > 0)) {
    const imgTags = html.match(/<img\b[^>]*>/gi) || [];
    for (const tag of imgTags) {
      const attrs = parseAttributes(tag);
      const src = attrs.src || attrs['data-src'] || '';
      if (!src) continue;

      const width = parseInt(attrs.width || '0', 10);
      const height = parseInt(attrs.height || '0', 10);
      if ((width > 0 && width < 64) || (height > 0 && height < 64)) continue;

      const metaHint = `${src} ${attrs.class || ''} ${attrs.alt || ''}`;
      if (/\b(favicon|sprite|pixel|spacer|1x1|avatar|profile_pic|s150x150|p50x50)\b/i.test(metaHint)) {
        continue;
      }

      resolveAndAdd(src, bodyImages);
      if (bodyImages.length >= 16) break;
    }
  }

  const combined = metaImages.length > 0 ? [...metaImages, ...bodyImages.slice(0, 8)] : bodyImages;
  if (combined.length === 0) return null;

  const finalTitle = title || deriveImageTitle(combined[0]);
  const images = combined.slice(0, 20).map((imgUrl, idx) => ({
    url: imgUrl,
    title: combined.length > 1 ? `${finalTitle} (${idx + 1})` : finalTitle,
  }));

  return {
    url: images[0].url,
    title: finalTitle,
    thumbnail: images[0].url,
    source,
    duration: null,
    uploader: '',
    mediaType: 'image',
    images,
  };
}

/**
 * Extracts image URLs from a webpage via OpenGraph/Twitter meta tags and <img> elements.
 */
async function extractImagesFromWebpage(targetUrl, source) {
  const host = source.toLowerCase();

  const fetchWithHeaders = async (userAgent) => {
    const res = await fetch(targetUrl, {
      headers: { ...BROWSER_HEADERS, 'User-Agent': userAgent },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('image/')) {
      if (res.body) res.body.cancel().catch(() => {});
      const finalUrl = res.url || targetUrl;
      const title = deriveImageTitle(finalUrl);
      return {
        url: finalUrl,
        title,
        thumbnail: finalUrl,
        source,
        duration: null,
        uploader: '',
        mediaType: 'image',
        images: [{ url: finalUrl, title }],
      };
    }

    const html = await res.text();
    return parseHtmlForImages(html, res.url || targetUrl, source);
  };

  try {
    const firstAttempt = await fetchWithHeaders(BROWSER_HEADERS['User-Agent']);
    if (firstAttempt) return firstAttempt;

    if (host.includes('twitter.com') || host.includes('x.com') || host.includes('instagram.com') || host.includes('facebook.com')) {
      return await fetchWithHeaders('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)');
    }
  } catch {
    // Ignore fetch/parse errors and return null
  }

  return null;
}

export async function POST(request) {
  try {
    const { url, format } = await request.json();

    if (!url) {
      return NextResponse.json({ error: 'URL is required' }, { status: 400 });
    }

    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return NextResponse.json({ error: 'Only http and https URLs are supported' }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: 'Invalid URL provided' }, { status: 400 });
    }

    const source = getSourceHost(url);

    // Handle Image mode
    if (format === 'image') {
      const directImage = await checkDirectImage(url, source);
      if (directImage) {
        return NextResponse.json(directImage);
      }

      // Check platform-specific image/carousel extractors first (Instagram, Twitter/X, Reddit)
      if (source.includes('instagram.com')) {
        const igResult = await extractInstagramImages(url, source);
        if (igResult) return NextResponse.json(igResult);
      } else if (source.includes('twitter.com') || source.includes('x.com')) {
        const twResult = await extractTwitterImages(url, source);
        if (twResult) return NextResponse.json(twResult);
      } else if (source.includes('reddit.com')) {
        const redditResult = await extractRedditImages(url, source);
        if (redditResult) return NextResponse.json(redditResult);
      }

      try {
        const info = await runYtdlp(url);
        const ytdlpImages = extractImagesFromYtdlpInfo(info, source);
        if (ytdlpImages) {
          return NextResponse.json(ytdlpImages);
        }
      } catch {
        // yt-dlp does not support image-only posts on many sites; fall back to HTML extraction
      }

      const webpageImages = await extractImagesFromWebpage(url, source);
      if (webpageImages) {
        return NextResponse.json(webpageImages);
      }

      return NextResponse.json(
        { error: 'Could not find any downloadable images at this URL.' },
        { status: 400 }
      );
    }

    // Handle Video / Audio mode
    let info;
    try {
      info = await runYtdlp(url);
    } catch (execError) {
      console.error('yt-dlp stderr:', execError.stderr);
      console.error('yt-dlp error:', execError.message);

      // If user pasted a direct image URL while Video/Audio was selected, handle it seamlessly
      const directImage = await checkDirectImage(url, source);
      if (directImage) {
        return NextResponse.json(directImage);
      }

      const errMsg = (execError.stderr || execError.message || '').toLowerCase();
      if (errMsg.includes('unsupported url') || errMsg.includes('is not a valid url')) {
        return NextResponse.json(
          { error: 'This URL is not supported for video/audio. Try switching to Image mode or use YouTube, TikTok, Instagram, Twitter, or Facebook.' },
          { status: 400 }
        );
      }
      if (errMsg.includes('private video') || errMsg.includes('sign in') || errMsg.includes('login')) {
        return NextResponse.json({ error: 'This content is private or requires authentication.' }, { status: 400 });
      }
      return NextResponse.json(
        { error: 'Failed to process the URL: ' + (execError.stderr || execError.message).substring(0, 200) },
        { status: 500 }
      );
    }

    let downloadUrl = '';
    const title = info.title || 'Media File';
    const thumbnail = info.thumbnail || '';

    if (format === 'audio') {
      const audioFormats = (info.formats || [])
        .filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
        .sort((a, b) => (b.abr || 0) - (a.abr || 0));

      if (audioFormats.length > 0) {
        downloadUrl = audioFormats[0].url;
      } else if (info.url) {
        downloadUrl = info.url;
      } else if (info.formats && info.formats.length > 0) {
        downloadUrl = info.formats[info.formats.length - 1].url;
      }
    } else {
      const combinedFormats = (info.formats || [])
        .filter((f) => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none')
        .sort((a, b) => (b.height || 0) - (a.height || 0));

      if (combinedFormats.length > 0) {
        downloadUrl = combinedFormats[0].url;
      } else if (info.url) {
        downloadUrl = info.url;
      } else if (info.formats && info.formats.length > 0) {
        downloadUrl = info.formats[info.formats.length - 1].url;
      }
    }

    if (!downloadUrl) {
      return NextResponse.json({ error: 'Could not find a downloadable format for this URL' }, { status: 400 });
    }

    return NextResponse.json({
      url: downloadUrl,
      title,
      thumbnail,
      source,
      duration: info.duration || null,
      uploader: info.uploader || info.channel || '',
      mediaType: format === 'audio' ? 'audio' : 'video',
    });
  } catch (error) {
    console.error('Download API Error:', error);
    return NextResponse.json(
      { error: 'Internal server error: ' + (error.message || '').substring(0, 200) },
      { status: 500 }
    );
  }
}
