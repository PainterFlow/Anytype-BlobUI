function markdown() {
  if (!window.BlobUI?.Markdown) throw new Error("The Markdown service is not available.");
  return window.BlobUI.Markdown;
}

function markdownMedia() {
  if (!window.BlobUI?.MarkdownMedia) throw new Error("The Markdown media service is not available.");
  return window.BlobUI.MarkdownMedia;
}

function videoPlayer() {
  if (!window.BlobUI?.VideoPlayer) throw new Error("The video player service is not available.");
  return window.BlobUI.VideoPlayer;
}

export function parseMediaManifest(source) {
  return markdown().parseMediaManifest(source);
}

export function mediaAliases(source) {
  return markdown().mediaAliases(source);
}

export function renderMarkdown(source, media) {
  return markdown().render(source, media);
}

export function attachMarkdownImages(container) {
  markdown().attachImages(container);
}

export function destroyMarkdownImages(container) {
  window.BlobUI.MarkdownImageViewer?.destroyTree(container);
}

export function loadMarkdownImage(source) {
  return markdownMedia().loadImage(source);
}

export function loadMarkdownVideo(source) {
  return markdownMedia().loadVideo(source);
}

export function attachVideoPlayer(host, media) {
  videoPlayer().attachExisting(host, media);
}

export function destroyVideoPlayers(container) {
  window.BlobUI.VideoPlayer?.destroyTree(container);
}
