'use client';
import React, { useState } from 'react';
import styles from './ResultCard.module.css';

export default function ResultCard({ result }) {
  const [selectedUrl, setSelectedUrl] = useState(null);
  const [failedDirectUrls, setFailedDirectUrls] = useState({});
  const [downloadingAllProgress, setDownloadingAllProgress] = useState(null);

  if (!result) return null;

  const isImageResult = result.mediaType === 'image' || (Array.isArray(result.images) && result.images.length > 0);
  const images = Array.isArray(result.images) ? result.images : [];
  const foundIndex = images.findIndex((img) => img.url === selectedUrl);
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  const activeImage = images[activeIndex] || null;
  const activeUrl = activeImage?.url || result.url;
  const activeTitle = activeImage?.title || result.title || 'Media File';
  const previewUrl = isImageResult ? (activeImage?.url || result.thumbnail || result.url) : result.thumbnail;

  const getPreviewSrc = (imgUrl) => {
    if (!imgUrl) return '';
    return failedDirectUrls[imgUrl]
      ? `/api/proxy?url=${encodeURIComponent(imgUrl)}&mode=preview`
      : imgUrl;
  };

  const getProxyDownloadUrl = (targetUrl, title) =>
    `/api/proxy?url=${encodeURIComponent(targetUrl)}&title=${encodeURIComponent(title || 'media')}`;

  const handleImgError = (imgUrl) => {
    if (imgUrl && !failedDirectUrls[imgUrl]) {
      setFailedDirectUrls((prev) => ({ ...prev, [imgUrl]: true }));
    }
  };

  const handleDownloadAll = async () => {
    if (images.length === 0 || downloadingAllProgress !== null) return;
    setDownloadingAllProgress({ current: 0, total: images.length });

    try {
      for (let i = 0; i < images.length; i++) {
        setDownloadingAllProgress({ current: i + 1, total: images.length });
        const img = images[i];
        const fileTitle = img.title || `${result.title || 'image'}_${i + 1}`;
        const proxyUrl = getProxyDownloadUrl(img.url, fileTitle);

        try {
          const res = await fetch(proxyUrl);
          if (!res.ok) throw new Error('Fetch failed');
          const disposition = res.headers.get('content-disposition') || '';
          const match = disposition.match(/filename="([^"]+)"/i);
          const filename = match?.[1] || `image_${i + 1}.jpg`;
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = blobUrl;
          link.download = filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
        } catch {
          const fallbackLink = document.createElement('a');
          fallbackLink.href = proxyUrl;
          fallbackLink.download = `${fileTitle}.jpg`;
          document.body.appendChild(fallbackLink);
          fallbackLink.click();
          document.body.removeChild(fallbackLink);
        }

        if (i < images.length - 1) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }
    } finally {
      setDownloadingAllProgress(null);
    }
  };

  const formatDuration = (seconds) => {
    if (!seconds) return '';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className={`glass glass-panel ${styles.cardContainer}`}>
      <div className={styles.mediaInfo}>
        <div className={isImageResult ? styles.imagePreviewContainer : styles.thumbnailContainer}>
          {previewUrl ? (
            <img
              src={getPreviewSrc(previewUrl)}
              alt={activeTitle}
              className={isImageResult ? styles.imagePreview : styles.thumbnail}
              onError={() => handleImgError(previewUrl)}
            />
          ) : (
            <div className={styles.thumbnailPlaceholder}>
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"></rect>
                <line x1="7" y1="2" x2="7" y2="22"></line>
                <line x1="17" y1="2" x2="17" y2="22"></line>
                <line x1="2" y1="12" x2="22" y2="12"></line>
                <line x1="2" y1="7" x2="7" y2="7"></line>
                <line x1="2" y1="17" x2="7" y2="17"></line>
                <line x1="17" y1="7" x2="22" y2="7"></line>
                <line x1="17" y1="17" x2="22" y2="17"></line>
              </svg>
            </div>
          )}
          {result.duration && (
            <span className={styles.duration}>{formatDuration(result.duration)}</span>
          )}
          {isImageResult && images.length > 1 && (
            <span className={styles.duration}>
              {activeIndex + 1} / {images.length}
            </span>
          )}
        </div>

        <div className={styles.details}>
          <h3 className={styles.title}>{result.title || 'Media File'}</h3>
          <div className={styles.meta}>
            {result.uploader && <span className={styles.uploader}>{result.uploader}</span>}
            <span className={styles.source}>{result.source || 'Unknown'}</span>
            {isImageResult && (
              <span className={styles.typeBadge}>
                {images.length > 1 ? `${images.length} Images` : 'Image'}
              </span>
            )}
          </div>

          <div className={styles.actions}>
            {activeUrl && (
              <a
                href={getProxyDownloadUrl(activeUrl, activeTitle)}
                className={`btn btn-primary ${styles.downloadBtn}`}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '0.5rem' }}>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="7 10 12 15 17 10"></polyline>
                  <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
                {isImageResult
                  ? images.length > 1
                    ? `Download Image #${activeIndex + 1}`
                    : 'Download Image'
                  : 'Download File'}
              </a>
            )}

            {isImageResult && images.length > 1 && (
              <button
                type="button"
                onClick={handleDownloadAll}
                disabled={downloadingAllProgress !== null}
                className={`btn ${styles.downloadAllBtn} ${downloadingAllProgress !== null ? 'btn-disabled' : ''}`}
              >
                {downloadingAllProgress !== null
                  ? `Downloading ${downloadingAllProgress.current}/${downloadingAllProgress.total}...`
                  : `Download All (${images.length} Images)`}
              </button>
            )}
          </div>
        </div>
      </div>

      {isImageResult && images.length > 1 && (
        <div className={styles.gallerySection}>
          <p className={styles.galleryLabel}>
            All Photos ({images.length}) — click a photo to preview or download individually:
          </p>
          <div className={styles.galleryGrid}>
            {images.map((img, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <div
                  key={`${img.url}-${idx}`}
                  className={`${styles.galleryItem} ${isSelected ? styles.galleryItemActive : ''}`}
                >
                  <button
                    type="button"
                    className={styles.galleryThumbBtn}
                    onClick={() => setSelectedUrl(img.url)}
                    title={img.title || `Photo ${idx + 1}`}
                  >
                    <span className={styles.galleryIndexBadge}>#{idx + 1}</span>
                    <img
                      src={getPreviewSrc(img.url)}
                      alt={img.title || `Photo ${idx + 1}`}
                      className={styles.galleryThumb}
                      onError={() => handleImgError(img.url)}
                    />
                  </button>
                  <a
                    href={getProxyDownloadUrl(img.url, img.title || `image_${idx + 1}`)}
                    className={styles.galleryDownloadLink}
                    title={`Download Photo #${idx + 1}`}
                  >
                    Download #{idx + 1}
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
