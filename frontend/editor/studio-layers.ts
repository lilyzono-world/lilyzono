import { t, tf } from '../i18n.js';
import type { PageEditorHandle, PageViewMode } from '../local-typeset/session.js';
import { studioFramesFor } from '../local-typeset/project.js';

type LayersEditor = Pick<PageEditorHandle, 'hasCleanLayer' | 'hasPaintLayer' | 'hasMask' | 'dialogueEntries' | 'selectedDialogue' | 'viewMode'>;
interface PageLayers {
  file?: File;
  index: number;
  total: number;
  thumbnail?: string;
  editor?: LayersEditor;
  busy: boolean;
  view(mode: PageViewMode): void;
  edit(index?: number): void;
  add?(): void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Present live page assets; the PSD editor maintains its own independent layer tree. */
export function renderStudioLayers(root: HTMLElement, page: PageLayers): void {
  if (!page.file) {
    root.replaceChildren(element('p', 'studio-layers-empty', t('layers.empty', 'Mở một trang để xem các lớp.')));
    return;
  }
  const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.layerKey : undefined;
  const editor = page.editor;
  const header = element('header', 'studio-layers-header');
  const pageNo = String(page.index + 1).padStart(2, '0');
  const total = String(page.total).padStart(2, '0');
  const pageTitle = tf('layers.pageShort', 'Trang {num}', { num: pageNo });
  header.append(element('h2', 'studio-layers-name', pageTitle));
  header.title = page.file.name;
  const group = (title: string, count: number) => {
    const section = element('section', 'studio-layers-group');
    const heading = element('h3', 'studio-layers-heading', title);
    heading.append(element('span', 'studio-layers-count', String(count)));
    const list = element('ul', 'studio-layers-list');
    section.append(heading, list);
    return { section, list };
  };
  const row = (list: HTMLElement, key: string, label: string, mark: string, activate?: () => void, current = false) => {
    const li = element('li', 'studio-layers-item');
    const control = activate ? element('button', 'studio-layers-row') : element('div', 'studio-layers-row');
    if (control instanceof HTMLButtonElement) {
      control.type = 'button';
      control.disabled = page.busy;
      control.addEventListener('click', activate!);
    }
    control.dataset.layerKey = key;
    if (current) control.setAttribute('aria-current', 'true');
    const icon = element('span', 'studio-layers-icon', mark);
    icon.setAttribute('aria-hidden', 'true');
    if (key === 'original' && page.thumbnail) {
      const img = element('img', 'studio-layers-thumb');
      img.alt = '';
      img.src = page.thumbnail;
      icon.replaceChildren(img);
    }
    control.append(icon, element('span', 'studio-layers-label', label));
    li.append(control);
    list.append(li);
    return control;
  };

  const entries = editor?.dialogueEntries ?? [];
  const objects = group(t('layers.objects', 'Vùng thoại'), entries.length);
  const frames = studioFramesFor(page.file);
  let treeCount = 0;
  const addRow = (list: HTMLElement, key: string, name: string, symbol: string, kind: string, action?: () => void, selected = false) => {
    const item = row(list, key, name, symbol, action, selected);
    item.querySelector('.studio-layers-label')?.append(element('small', 'studio-layer-kind', kind));
    treeCount++;
    return item;
  };
  const groupBranches = frames.map((frame, index) => {
    const branch = element('ul', 'studio-layer-branch');
    const parent = addRow(objects.list, `frame-${index}`, frame.name, '▣', t('layers.frame', 'Khung truyện'), () => {
      branch.hidden = !branch.hidden;
      parent.setAttribute('aria-expanded', String(!branch.hidden));
    });
    parent.setAttribute('aria-expanded', 'true');
    parent.parentElement?.append(branch);
    return branch;
  });
  let bubble = 0;
  for (const [i, entry] of entries.entries()) {
    const label = entry.translation.trim() || entry.ja.trim() || tf('dyn.inspector.boxNum', 'Vùng {num}', { num: i + 1 });
    let target = objects.list;
    if (frames.length) {
      const x = (entry.room.left + entry.room.right) / 2;
      const y = (entry.room.top + entry.room.bottom) / 2;
      const f = frames.findIndex(({ bounds: r }) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
      if (f >= 0) target = groupBranches[f];
      if (entry.balloon) {
        const branch = element('ul', 'studio-layer-branch');
        const balloon = addRow(target, `bubble-${i}`, tf('layers.bubble', 'Bóng thoại {num}', { num: String(++bubble).padStart(2, '0') }), '◌', t('layers.balloonKind', 'Bong bóng'), () => {
          branch.hidden = !branch.hidden;
          balloon.setAttribute('aria-expanded', String(!branch.hidden));
        });
        balloon.setAttribute('aria-expanded', 'true');
        balloon.parentElement?.append(branch);
        target = branch;
      } else if (entry.ja.trim()) {
        addRow(target, `source-${i}`, entry.ja, 'T', t('layers.sourceText', 'Chữ gốc'), () => page.edit(i));
      }
    }
    const control = frames.length
      ? addRow(target, `text-${i}`, label.replace(/\s+/g, ' '), 'T', t('layers.textKind', 'Khối chữ'), () => page.edit(i), (editor?.selectedDialogue ?? 0) === i)
      : row(target, `text-${i}`, label, 'T', () => page.edit(i), i === editor?.selectedDialogue);
    const action = tf('layers.editObject', 'Sửa vùng thoại {num}: {text}', { num: i + 1, text: label });
    control.title = action;
    if (entry.visible === false) {
      const hidden = t('dyn.inspector.hiddenTag', 'Ẩn');
      control.append(element('small', 'studio-layers-note', hidden));
      control.setAttribute('aria-label', `${action} · ${hidden}`);
    } else control.setAttribute('aria-label', action);
  }
  if (!entries.length) {
    const edit = element('button', 'studio-layers-edit', t('layers.edit', 'Mở bảng thoại'));
    edit.type = 'button';
    edit.dataset.layerKey = 'edit';
    edit.disabled = page.busy;
    edit.addEventListener('click', () => page.edit());
    objects.section.append(element('p', 'studio-layers-hint', t('layers.noObjects', 'Chưa có vùng thoại.')), edit);
  }

  const images = group(t('layers.images', 'Lớp ảnh'), 1 + Number(!!editor?.hasCleanLayer) + Number(!!editor?.hasPaintLayer) + Number(!!editor?.hasMask));
  if (editor?.hasMask) row(images.list, 'mask', t('studio.viewMask', 'Lớp Mask'), '▧', () => page.view('mask'), editor.viewMode === 'mask');
  if (editor?.hasPaintLayer) row(images.list, 'paint', t('layers.paint', 'Lớp vẽ'), '✎');
  if (editor?.hasCleanLayer) row(images.list, 'clean', t('layers.clean', 'Ảnh sạch'), '▧', () => page.view('clean'), editor.viewMode === 'clean');
  row(images.list, 'original', t('layers.source', 'Ảnh gốc'), '▧', editor && (() => page.view('original')), !editor || editor.viewMode === 'original');
  const body = element('div', 'studio-layers-body');
  const footer = element('footer', 'studio-layers-footer');
  const add = element('button', 'studio-layers-edit', t('layers.add', '+ Thêm lớp'));
  add.type = 'button';
  add.disabled = page.busy || !page.add;
  add.addEventListener('click', () => page.add?.());
  footer.append(add, element('span', 'studio-layers-position', `${pageTitle} / ${total}`));
  if (frames.length) {
    root.classList.add('studio-layers-tree');
    header.append(element('span', 'studio-layers-position', tf('layers.count', '{count} lớp', { count: treeCount })));
    body.append(objects.list);
  } else {
    root.classList.remove('studio-layers-tree');
    body.append(objects.section, images.section);
  }
  root.replaceChildren(header, body, footer);
  if (focused) root.querySelector<HTMLElement>(`button[data-layer-key="${focused}"]`)?.focus({ preventScroll: true });
}
