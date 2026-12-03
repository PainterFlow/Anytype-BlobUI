import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useScrollbar } from "../shared/use-scrollbar.js";
import { createModalController } from "../shared/modal-controller.js";
import { attachMarkdownImages, attachVideoPlayer, destroyMarkdownImages, destroyVideoPlayers, loadMarkdownImage, loadMarkdownVideo, mediaAliases, parseMediaManifest, renderMarkdown } from "../services/markdown-service.js";
import { AdaptiveButton } from "../shared/liquid-glass-adaptive.jsx";
const imageCache = new Map();
let mediaManifestPromise;

function loadMediaManifest() {
  if (!mediaManifestPromise) {
    mediaManifestPromise = fetch("./md-images.yaml").then(response => {
      if (!response.ok) throw new Error(`Markdown media manifest request failed (${response.status}).`);
      return response.text();
    }).then(yaml => parseMediaManifest(yaml))
      .catch(error => {
        mediaManifestPromise = null;
        throw error;
      });
  }
  return mediaManifestPromise;
}

async function imageAsset(alias, images) {
  if (!imageCache.has(alias)) {
    const promise = (async () => {
      const image = images[alias];
      if (!image) return null;
      const loaded = await loadMarkdownImage(image.src);
      return loaded ? { ...loaded, alt: image.alt } : null;
    })().catch(() => null);
    imageCache.set(alias, promise);
  }
  return imageCache.get(alias);
}

async function videoAsset(source) {
  return loadMarkdownVideo(source);
}

async function mediaForMarkdown(markdown) {
  const source = String(markdown || "");
  const aliases = mediaAliases(source);
  const altByAlias = new Map([...source.matchAll(/!\[([^\]]*)\]\(@([A-Za-z0-9][A-Za-z0-9_-]{0,63})\)/g)].map(match => [match[2], match[1].trim()]));
  const manifest = await loadMediaManifest();
  const images = Object.create(null);
  const videos = Object.create(null);
  await Promise.all([...aliases].map(async alias => {
    const image = await imageAsset(alias, manifest.images);
    if (image) images[alias] = { ...image, alt: altByAlias.get(alias) || image.alt };
    const video = manifest.videos[alias];
    if (!video) return;
    const loaded = await videoAsset(video.src);
    if (loaded) videos[alias] = { ...loaded, alt: altByAlias.get(alias) || video.alt };
  }));
  return { images, videos };
}

export async function loadMarkdownFile(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Markdown request failed (${response.status}).`);
  const markdown = (await response.text()).trim();
  if (!markdown) throw new Error("Markdown file is empty.");
  return { markdown, ...await mediaForMarkdown(markdown) };
}

function splitMarkdownTitle(markdown) {
  const source = String(markdown || "");
  const match = source.match(/^([^\n]+)\n+/);
  if (!match) return { title: "", body: source };
  // Strip the first line plus every empty line directly below it so the body
  // does not start with awkward blank space once the title moves to the header.
  return { title: match[1].replace(/^#+\s*/, "").trim(), body: source.slice(match[0].length) };
}

/** Render sanitized Markdown in React and attach the shared accessible media controllers. */
export function MarkdownView({ markdown = "", images, videos, id, className = "markdown-content", ...regionProps }) {
  const containerRef = useRef(null);
  const [videoSlots, setVideoSlots] = useState([]);
  const liquidHeader = typeof document !== "undefined" && document.documentElement.dataset.liquidGlass === "enabled";
  const { title, body } = useMemo(() => liquidHeader ? splitMarkdownTitle(markdown) : { title: "", body: markdown }, [markdown, liquidHeader]);
  const html = useMemo(() => renderMarkdown(body, { images, videos }), [body, images, videos]);
  useLayoutEffect(() => {
    const container = containerRef.current;
    const slots = Array.from(container?.querySelectorAll("[data-blobui-video]") || []);
    setVideoSlots(slots.map(slot => ({ slot, alias: slot.getAttribute("data-blobui-video") })));
  }, [html]);
  useEffect(() => {
    const container = containerRef.current;
    attachMarkdownImages(container);
    return () => {
      destroyVideoPlayers(container);
      destroyMarkdownImages(container);
    };
  }, [html]);
  return <>
    {liquidHeader && title ? <div className="liquid-md-header" aria-hidden="true">{title}</div> : null}
    <div {...regionProps} id={id} ref={containerRef} className={className} dangerouslySetInnerHTML={{ __html: html }} />
    {videoSlots.map(({ slot, alias }) => createPortal(<MarkdownVideo media={videos?.[alias]} label={slot.getAttribute("aria-label")} />, slot, alias))}
  </>;
}

export function DeveloperGuideReader({ visible = false }) {
  const contentRef = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [payload, setPayload] = useState(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!visible || payload) return undefined;
    let active = true;
    loadMarkdownFile("./dev-guide.md").then(result => {
      if (!active) return;
      setPayload(result);
      setLoadError(false);
    }).catch(() => {
      if (active) setLoadError(true);
    });
    return () => { active = false; };
  }, [visible, attempt, payload]);

  useScrollbar(contentRef, { active: visible, deps: [visible] });

  return <div className="documentation-layout">
    <main ref={contentRef} id="documentation-content" className="documentation-content" aria-label="Developer guide" tabIndex={-1}>
      {loadError ? <div id="documentation-load-error" className="documentation-load-error" role="alert">
        <p>Dev Guide could not be loaded.</p>
        <AdaptiveButton id="documentation-retry" type="button" className="banner-image-button" onClick={() => {
          setPayload(null);
          setLoadError(false);
          setAttempt(value => value + 1);
        }}>Try again</AdaptiveButton>
      </div> : payload ? <MarkdownView id="documentation-article" className="documentation-article dev-guide-article markdown-content"
        aria-label="Developer guide" markdown={payload.markdown} images={payload.images} videos={payload.videos} />
        : <p className="documentation-article-loading" role="status">Loading Dev Guide…</p>}
    </main>
  </div>;
}

const videoIconPaths = {
  play: "m7 4 10 6-10 6Z",
  pause: "M7 4v12M13 4v12",
  mute: "M9 4 5 7H2v6h3l4 3ZM13 7l5 6m0-6-5 6",
  volume: "M9 4 5 7H2v6h3l4 3ZM13 6a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  fullscreen: "M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5",
};

function VideoIcon({ name }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={videoIconPaths[name]} /></svg>;
}

function MarkdownVideo({ media, label }) {
  const hostRef = useRef(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!media || !host) return undefined;
    attachVideoPlayer(host, media);
    return () => destroyVideoPlayers(host);
  }, [media]);
  return <span ref={hostRef} className="markdown-video" tabIndex={0} role="group" aria-label={label || media?.alt || "Video"}>
    <video preload="metadata" muted playsInline controls={false} controlsList="nofullscreen" aria-label={label || media?.alt || "Video"} />
    <button type="button" className="markdown-video-overlay" aria-label="Play" title="Play"><VideoIcon name="play" /></button>
    <span className="markdown-video-controls">
      <button type="button" className="markdown-video-fullscreen" aria-label="Enter fullscreen" title="Enter fullscreen"><VideoIcon name="fullscreen" /></button>
      <input type="range" min="0" max="0" step="0.01" defaultValue="0" aria-label="Seek video" className="markdown-video-seek" />
      <span className="markdown-video-time">0:00 / 0:00</span>
      <button type="button" className="markdown-video-mute" aria-label="Unmute" title="Unmute"><VideoIcon name="mute" /></button>
      <input type="range" min="0" max="1" step="0.05" defaultValue="1" aria-label="Volume" className="markdown-video-volume" />
    </span>
    <span className="markdown-video-status" role="status">Loading video…</span>
  </span>;
}

const safeImageDataUrlPattern = /^data:image\/(png|jpeg|gif|webp);base64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/i;
function safeImageDataUrl(value) {
  const match = safeImageDataUrlPattern.exec(String(value || ""));
  if (!match || match[2].length < 16 || match[2].length % 4 !== 0) return "";
  let header;
  try { header = window.atob(match[2].slice(0, 16)); } catch { return ""; }
  const mime = match[1].toLowerCase();
  const valid = mime === "png" ? header.charCodeAt(0) === 0x89 && header.slice(1, 4) === "PNG"
    : mime === "jpeg" ? header.charCodeAt(0) === 0xff && header.charCodeAt(1) === 0xd8 && header.charCodeAt(2) === 0xff
      : mime === "gif" ? header.startsWith("GIF87a") || header.startsWith("GIF89a")
        : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP";
  return valid ? match[0] : "";
}

function markMarkdownImages(container) {
  for (const image of container?.querySelectorAll?.("img") || []) {
    if (image.closest("a") || !safeImageDataUrl(image.getAttribute("src"))) continue;
    image.classList.add("markdown-image-view-trigger");
    image.setAttribute("role", "button");
    image.setAttribute("tabindex", "0");
    image.setAttribute("aria-label", `Expand image: ${image.alt || "Documentation image"}`);
    image.title = image.title || "Expand image";
    image.draggable = false;
  }
}

let activeImageViewer = null;
function destroyImageViewerTree(container) {
  if (activeImageViewer?.sourceImage && container?.contains?.(activeImageViewer.sourceImage)) activeImageViewer.modal.close({ restoreFocus: false });
}
window.BlobUI = window.BlobUI || {};
window.BlobUI.MarkdownImageViewer = Object.freeze({ mount: markMarkdownImages, destroyTree: destroyImageViewerTree, isOpen: () => Boolean(activeImageViewer?.modal.isOpen()) });

/** A shared fullscreen image preview. Render once beside the application's dialogs. */
export function MarkdownImageViewer() {
  const [image, setImage] = useState(null);
  const [actualSize, setActualSize] = useState(false);
  const layerRef = useRef(null);
  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const stageRef = useRef(null);
  const previewRef = useRef(null);
  const modalRef = useRef(null);
  const sourceRef = useRef(null);
  const zoomAnchorRef = useRef(null);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    const modal = createModalController({ backdrop, dialog, initialFocus: () => previewRef.current,
      fallbackFocus: () => document.querySelector("#documentation-backdrop:not([hidden]) #documentation-content")
        || document.querySelector("#release-notes-backdrop:not([hidden]) #release-notes-content")
        || document.getElementById("help-button"),
      inertTargets: Array.from(document.body.children).filter(element => element !== layer),
      onClose() {
        sourceRef.current = null;
        activeImageViewer = null;
        setImage(null);
        setActualSize(false);
      },
    });
    modalRef.current = modal;
    const open = source => {
      if (sourceRef.current || modal.isOpen() || !source?.isConnected || source.closest("a")) return;
      const src = safeImageDataUrl(source.getAttribute("src"));
      if (!src) return;
      sourceRef.current = source;
      activeImageViewer = { modal, sourceImage: source };
      setImage({ src, alt: String(source.getAttribute("alt") || "").trim() });
      setActualSize(false);
      try { source.focus({ preventScroll: true }); } catch { source.focus(); }
    };
    const click = event => {
      const source = event.target?.closest?.(".markdown-content img.markdown-image-view-trigger");
      if (!source || source.closest("a") || !document.contains(source)) return;
      event.preventDefault();
      open(source);
    };
    const keydown = event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const source = event.target?.closest?.(".markdown-content img.markdown-image-view-trigger");
      if (!source || source.closest("a") || !document.contains(source)) return;
      event.preventDefault();
      open(source);
    };
    const toggleSize = event => {
      if (event.target === dialog || event.target === stageRef.current) modal.close();
    };
    document.addEventListener("click", click);
    document.addEventListener("keydown", keydown);
    dialog.addEventListener("pointerdown", toggleSize);
    return () => {
      modal.destroy();
      document.removeEventListener("click", click);
      document.removeEventListener("keydown", keydown);
      dialog.removeEventListener("pointerdown", toggleSize);
      if (activeImageViewer?.modal === modal) activeImageViewer = null;
      modalRef.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (image && !modalRef.current?.isOpen()) modalRef.current?.open();
  }, [image]);
  const toggleActualSize = event => {
    const stage = stageRef.current;
    const preview = previewRef.current;
    if (stage && preview && !actualSize) {
      const stageBounds = stage.getBoundingClientRect();
      const imageBounds = preview.getBoundingClientRect();
      const usePointer = event?.type === "click" && event.detail > 0;
      const clientX = usePointer ? event.clientX : imageBounds.left + imageBounds.width / 2;
      const clientY = usePointer ? event.clientY : imageBounds.top + imageBounds.height / 2;
      const sourceWidth = preview.naturalWidth || imageBounds.width;
      const sourceHeight = preview.naturalHeight || imageBounds.height;
      zoomAnchorRef.current = {
        imageX: Math.max(0, Math.min(sourceWidth, (clientX - imageBounds.left) * sourceWidth / imageBounds.width)),
        imageY: Math.max(0, Math.min(sourceHeight, (clientY - imageBounds.top) * sourceHeight / imageBounds.height)),
        viewportX: clientX - stageBounds.left,
        viewportY: clientY - stageBounds.top,
      };
    } else {
      zoomAnchorRef.current = null;
    }
    setActualSize(value => !value);
  };
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const anchor = zoomAnchorRef.current;
    if (image && actualSize && anchor) {
      const stageBounds = stage.getBoundingClientRect();
      const imageBounds = previewRef.current?.getBoundingClientRect();
      if (imageBounds) {
        const imageOriginX = imageBounds.left - stageBounds.left + stage.scrollLeft;
        const imageOriginY = imageBounds.top - stageBounds.top + stage.scrollTop;
        stage.scrollLeft = imageOriginX + anchor.imageX - anchor.viewportX;
        stage.scrollTop = imageOriginY + anchor.imageY - anchor.viewportY;
      }
    } else {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
    zoomAnchorRef.current = null;
  }, [actualSize, image]);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !actualSize || typeof ResizeObserver === "undefined") return;
    let width = stage.clientWidth;
    let height = stage.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = stage.clientWidth;
      const nextHeight = stage.clientHeight;
      stage.scrollLeft += (width - nextWidth) / 2;
      stage.scrollTop += (height - nextHeight) / 2;
      width = nextWidth;
      height = nextHeight;
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [actualSize]);
  const layer = <div ref={layerRef} className="markdown-image-viewer-layer">
    <div ref={backdropRef} className="confirm-backdrop markdown-image-viewer-backdrop" hidden>
      <section ref={dialogRef} className="confirm-dialog markdown-image-viewer-dialog" role="dialog" aria-modal="true" aria-label={image?.alt || "Image preview"} tabIndex={-1}>
        <div ref={stageRef} className={`markdown-image-viewer-stage${actualSize ? " is-actual-size" : ""}`} role="region" aria-label="Image preview; scroll to inspect the actual-size image" tabIndex={0}>
          {image && <img ref={previewRef} className="markdown-image-viewer-image" src={image.src} alt={image.alt} draggable={false} tabIndex={0} onError={() => modalRef.current?.close()}
            role="button" aria-pressed={String(actualSize)} aria-label={actualSize ? "Fit image to window" : "Show image at actual size"} onClick={toggleActualSize}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleActualSize(event); } }} />}
        </div>
      </section>
    </div>
  </div>;
  return createPortal(layer, document.body);
}
