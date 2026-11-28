// Media asset selector for CMS editors. Lists the private library with signed preview links and returns
// the chosen image as a repository path (/assets/media/<id>.<ext>). The image itself is copied into the
// repository only when a publish is approved. Nothing here makes the bucket public.
import { el, fmtBytes, MIME_LABEL } from './util.js';
import { BUCKET, SIGNED_SECONDS } from './storage.js';

export const DEFAULT_SOCIAL_IMAGE = '/og-image.png';
const ASSET_PATH = /^\/assets\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|avif)$/;

// True for the default image in the repository or a library image path that publishing can copy.
export function isValidSocialImage(p) {
  return p === DEFAULT_SOCIAL_IMAGE || ASSET_PATH.test(p);
}

// Repository path for a library asset. The extension follows the stored file (jpeg is written as jpg).
export function pathForAsset(asset) {
  const ext = asset.storage_path.split('.').pop();
  return `/assets/media/${asset.id}.${ext === 'jpeg' ? 'jpg' : ext}`;
}

// Mounts the picker into `box`. `onPick(path, asset)` runs when an image is chosen.
// Only images are listed: the publish step only copies images.
export async function mountPicker(sb, box, onPick) {
  box.replaceChildren(el('p', { className: 'adm-note', textContent: 'Loading the library…' }));
  const { data, error } = await sb.from('media_assets')
    .select('id, storage_path, original_name, mime_type, size_bytes, width, height, alt_text')
    .eq('kind', 'photo').eq('status', 'active')
    .order('created_at', { ascending: false }).limit(200);
  if (error) {
    box.replaceChildren(el('p', { className: 'adm-empty', textContent: 'The library could not be loaded. Try again.' }));
    return;
  }
  if (!data.length) {
    box.replaceChildren(el('p', { className: 'adm-empty', textContent: 'No images in the library yet. Upload one in the Media library.' }));
    return;
  }
  const urls = new Map();
  if (data.length) {
    const signed = await sb.storage.from(BUCKET).createSignedUrls(data.map((a) => a.storage_path), SIGNED_SECONDS);
    for (const item of signed.data ?? []) if (item.signedUrl) urls.set(item.path, item.signedUrl);
  }
  const search = el('input', { className: 'adm-input', type: 'search', placeholder: 'Search images by name', 'aria-label': 'Search images' });
  const note = el('p', { className: 'adm-note', role: 'status', 'aria-live': 'polite' });
  const grid = el('div', { className: 'adm-picker-grid' });
  const render = () => {
    const q = search.value.trim().toLowerCase();
    const rows = data.filter((a) => !q || a.original_name.toLowerCase().includes(q));
    note.textContent = rows.length ? `${rows.length} image${rows.length === 1 ? '' : 's'}. Choosing one copies it into the site when you publish.` : 'No images match this search.';
    grid.replaceChildren(...rows.map((a) => {
      const url = urls.get(a.storage_path);
      const btn = el('button', { type: 'button', className: 'adm-tile', 'aria-label': `Use ${a.original_name}` }, [
        el('div', { className: 'adm-thumb' }, url ? [el('img', { src: url, alt: a.alt_text || a.original_name, loading: 'lazy' })] : [el('span', { textContent: MIME_LABEL[a.mime_type] || 'Image' })]),
        el('span', { className: 'adm-tile-name', textContent: a.original_name }),
        el('span', { className: 'adm-tile-meta', textContent: `${a.width ?? '?'} × ${a.height ?? '?'} px · ${fmtBytes(Number(a.size_bytes))}` }),
      ]);
      btn.addEventListener('click', () => onPick(pathForAsset(a), a));
      return btn;
    }));
  };
  search.addEventListener('input', render);
  box.replaceChildren(search, note, grid);
  render();
}
