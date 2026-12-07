import { NextResponse } from 'next/server';

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
};

const KNOWN_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg', 'bmp', 'ico',
  'mp4', 'webm', 'mov', 'mkv',
  'mp3', 'm4a', 'ogg', 'wav', 'aac', 'flac',
]);

function resolveExtension(contentType, targetUrl) {
  const normalizedType = (contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[normalizedType]) {
    return MIME_TO_EXT[normalizedType];
  }

  try {
    const pathname = new URL(targetUrl).pathname;
    const match = pathname.match(/\.([a-z0-9]+)$/i);
    if (match && KNOWN_EXTS.has(match[1].toLowerCase())) {
      return match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    }
  } catch {
    // Ignore URL parse issues
  }

  if (normalizedType.startsWith('image/')) {
    return normalizedType.slice('image/'.length).replace('+xml', '') || 'jpg';
  }
  if (normalizedType.startsWith('audio/')) return 'mp3';
  if (normalizedType.includes('webm')) return 'webm';
  return 'mp4';
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get('url');
  const mode = searchParams.get('mode');
  let title = searchParams.get('title') || 'media';

  // Clean up title for filename
  title = title.replace(/[^\w\s-]/gi, '').trim().replace(/\s+/g, '_');
  if (!title) title = 'media';

  if (!url) {
    return new NextResponse('URL is required', { status: 400 });
  }

  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return new NextResponse('Unsupported protocol', { status: 400 });
    }
  } catch {
    return new NextResponse('Invalid URL', { status: 400 });
  }

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch: ${res.status} ${res.statusText}`);
    }

    const headers = new Headers(res.headers);
    const contentType = headers.get('content-type') || '';

    if (mode === 'preview') {
      headers.delete('content-disposition');
      headers.delete('cross-origin-resource-policy');
    } else {
      const ext = resolveExtension(contentType, url);
      headers.set('Content-Disposition', `attachment; filename="${title}.${ext}"`);
    }

    // Remove headers that might cause issues
    headers.delete('content-encoding');
    headers.delete('transfer-encoding');

    return new NextResponse(res.body, {
      status: res.status,
      headers,
    });
  } catch (error) {
    console.error('Proxy Error:', error);
    return new NextResponse('Error fetching media', { status: 500 });
  }
}
