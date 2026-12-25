'use strict';
const path = require('node:path');

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const VIDEO_EXT = /\.(mp4|mov|avi|mkv|m4v|wmv|mts|m2ts|3gp|mpe?g|webm|flv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|heic|heif|webp|bmp|tiff?|dng|cr2|cr3|nef|arw|orf|rw2|raf|pef|srw|avif)$/i;
const MAX_NAME = 150;

/** Makes one path segment that Windows accepts. Can never return "", "." or "..". */
function safeName(name) {
  let s = String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  if (s.length > MAX_NAME) {
    const ext = path.extname(s).slice(0, 20);
    s = s.slice(0, MAX_NAME - ext.length) + ext;
  }
  if (!s) return '_';
  return RESERVED.test(s) ? `_${s}` : s;
}

function mediaType(node) {
  const props = node.contentProperties ?? {};
  const type = props.contentType ?? '';
  if (type.startsWith('video/') || props.video || VIDEO_EXT.test(node.name)) return 'video';
  if (type.startsWith('image/') || props.image || IMAGE_EXT.test(node.name)) return 'photo';
  return 'other';
}

/** Date taken when known, otherwise date uploaded. */
function nodeDate(node) {
  for (const value of [node.contentProperties?.contentDate, node.createdDate]) {
    const date = new Date(value ?? NaN);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

function amazonFolder(node, folders) {
  const parts = [];
  const seen = new Set();
  let folder = folders.get(node.parents?.[0]);
  while (folder && !folder.isRoot && folder.name && !seen.has(folder.id)) {
    seen.add(folder.id);
    parts.unshift(safeName(folder.name));
    folder = folders.get(folder.parents?.[0]);
  }
  return parts;
}

function folderFor(node, layout, folders) {
  if (layout === 'flat') return [];
  if (layout === 'folders') return amazonFolder(node, folders);
  const date = nodeDate(node);
  if (!date) return ['Unknown date'];
  return [String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, '0')];
}

/** `name.jpg` -> `name (tag).jpg` */
function withTag(relative, tag) {
  const { dir, name, ext } = path.parse(relative);
  return path.join(dir, `${name} (${tag})${ext}`);
}

/**
 * Gives every node its own relative path. Windows paths ignore case, so `taken` holds lower case.
 * Clashing names get the node id, which is stable between runs.
 */
function planPaths(nodes, { layout, folders = new Map(), taken = new Set() }) {
  return nodes.map((node) => {
    let relative = path.join(...folderFor(node, layout, folders), safeName(node.name));
    if (taken.has(relative.toLowerCase())) relative = withTag(relative, safeName(node.id));
    taken.add(relative.toLowerCase());
    return { node, relative };
  });
}

module.exports = { safeName, mediaType, nodeDate, planPaths, withTag };
