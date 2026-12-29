import { formatMoney, type SavedItem } from '@tracer/core';
import { collectionNameLimit, type CollectionsSnapshot, type ItemCollection } from './collections';

type View = 'saved' | 'collections' | { collectionId: string };
interface Options {
  app: HTMLElement;
  list: HTMLElement;
  count: HTMLElement;
  savedTab: HTMLButtonElement;
  collectionsTab: HTMLButtonElement;
  protectedTab: HTMLButtonElement;
  request: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
  watchlist: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
  showItems: () => void;
  renderProduct: (row: HTMLElement, item: SavedItem) => void;
  displayItem: (item: SavedItem) => SavedItem;
  updateCount: (count: number) => void;
  monitoringEnabled: () => boolean;
}

const folderSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const plusSvg = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const openItemSvg = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M10 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3M15 4h5v5M20 4 10 14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const addToCollectionSvg = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v4M18 15v6M15 18h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const removeItemSvg = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text: string, action: () => void, className = 'collection-button'): HTMLButtonElement {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

/** UI-only controller; the background repository remains the sole storage writer. */
export class CollectionsView {
  private view: View = 'saved';
  private visible = false;
  private run = 0;
  private snapshot: CollectionsSnapshot = { items: [], collections: [] };
  private toolbar = element('div', 'collections-toolbar');
  private notice = element('p', 'collections-notice');
  private modal: HTMLElement | null = null;
  private modalBusy = false;
  private returnFocus: HTMLElement | null = null;
  private dirty = false;
  private pendingHeadingId: string | null = null;
  private typingHeadingId: string | null = null;
  private typingHeadingName: string | null = null;
  private headingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private options: Options) {
    this.toolbar.hidden = true;
    this.notice.hidden = true;
    this.notice.setAttribute('role', 'status');
    const viewport = options.list.parentElement!;
    viewport.before(this.toolbar, this.notice);
  }

  showSaved(refresh = true): Promise<void> { return this.show('saved', refresh); }
  showCollections(): Promise<void> { return this.show('collections', false); }
  restore(): Promise<void> { return this.show(this.view, true); }
  refresh(): void {
    if (!this.visible) return;
    if (this.modal) { this.dirty = true; return; }
    void this.show(this.view, false);
  }
  back(): boolean {
    if (!this.visible || typeof this.view !== 'object') return false;
    void this.showCollections();
    return true;
  }
  leave(): void {
    this.visible = false;
    this.run += 1;
    this.stopHeadingTyping();
    this.pendingHeadingId = null;
    const heading = this.options.app.querySelector<HTMLElement>('.items-heading h1');
    if (heading) {
      heading.removeAttribute('translate');
      heading.textContent = 'Your items';
      heading.removeAttribute('aria-label');
      heading.removeAttribute('title');
    }
    this.closeModal(false);
    this.toolbar.hidden = true;
    this.notice.hidden = true;
  }

  private async show(view: View, refresh: boolean): Promise<void> {
    const same = this.visible && JSON.stringify(view) === JSON.stringify(this.view);
    if (!same) {
      this.stopHeadingTyping();
      this.pendingHeadingId = typeof view === 'object' ? view.collectionId : null;
    }
    this.view = view;
    this.visible = true;
    const run = ++this.run;
    this.options.showItems();
    this.renderHeading();
    this.options.savedTab.setAttribute('aria-pressed', String(view === 'saved'));
    this.options.collectionsTab.setAttribute('aria-pressed', String(view !== 'saved'));
    this.options.protectedTab.setAttribute('aria-pressed', 'false');
    const viewport = this.options.list.parentElement!;
    if (view === 'collections') viewport.after(this.toolbar, this.notice);
    else viewport.before(this.toolbar, this.notice);
    this.toolbar.hidden = !same;
    this.notice.hidden = true;
    if (!same) {
      this.toolbar.replaceChildren();
      this.options.list.replaceChildren(element('p', 'collections-loading', 'Loading…'));
      this.options.list.scrollTop = 0;
      this.options.count.textContent = '…';
    }
    try {
      const snapshot = await this.options.request<CollectionsSnapshot>('SNAPSHOT');
      if (run !== this.run || !this.visible) return;
      this.snapshot = snapshot;
      this.options.updateCount(snapshot.items.length);
      if (typeof view === 'object' && !snapshot.collections.some(item => item.id === view.collectionId)) {
        await this.showCollections();
        return;
      }
      // Capture after the await: don't jump back if the user scrolled meanwhile.
      const scrollTop = same ? this.options.list.scrollTop : 0;
      this.render();
      this.options.list.scrollTop = scrollTop;
      if (refresh && this.options.monitoringEnabled() && view !== 'collections') {
        void this.options.watchlist('MONITOR', { onlyStale: true }).then(() => {
          if (this.visible && run === this.run) this.refresh();
        }).catch(() => {
          if (this.visible && run === this.run && snapshot.items.length && this.options.monitoringEnabled()) {
            this.showError(new Error('Couldn’t sync prices. Showing the last saved prices.'));
          }
        });
      }
    } catch (error) {
      if (run !== this.run || !this.visible) return;
      if (!same) {
        this.pendingHeadingId = null;
        this.renderHeading();
        this.toolbar.hidden = false;
        this.toolbar.replaceChildren(button('Try again', () => { void this.show(this.view, refresh); }));
        this.options.list.replaceChildren(this.empty('Couldn’t load your items.', 'Your saved data is still here. Try again.'));
        this.options.count.textContent = '—';
      }
      this.showError(error);
    }
  }

  private render(): void {
    const { list, count } = this.options;
    const { items, collections } = this.snapshot;
    this.toolbar.hidden = false;
    this.toolbar.replaceChildren();
    this.toolbar.dataset.collectionDetail = String(typeof this.view === 'object');
    this.renderHeading(true);
    if (this.view === 'collections') {
      count.textContent = `${collections.length} ${collections.length === 1 ? 'collection' : 'collections'}`;
      this.toolbar.append(element('p', 'collections-caption', 'A place for every kind of find.'), this.newButton());
      if (!collections.length) {
        list.replaceChildren(this.empty('Start a collection.', 'Group your saved finds into outfits, wishlists, or whatever you have in mind.'));
        return;
      }
      list.replaceChildren(...collections.map(collection => this.collectionCard(collection)));
      return;
    }
    const collectionId = typeof this.view === 'object' ? this.view.collectionId : null;
    const collection = collections.find(item => item.id === collectionId);
    if (collection) {
      const controls = element('div', 'collection-controls');
      controls.append(button('Rename', () => this.nameDialog(collection), 'collection-text-button'), button('Delete', () => this.deleteDialog(collection), 'collection-text-button collection-danger'));
      this.toolbar.append(controls, button('Add items', () => this.itemsDialog(collection), 'collection-button collection-button-primary'));
    } else {
      this.toolbar.append(element('p', 'collections-caption', 'All your finds, together.'), this.newButton());
    }
    const included = collection ? new Set(collection.itemIds) : null;
    const selected = items.filter(item => !included || included.has(item.id)).map(this.options.displayItem).sort((a, b) =>
      Number(b.monitoringStatus === 'price_dropped') - Number(a.monitoringStatus === 'price_dropped') || b.savedAt.localeCompare(a.savedAt),
    );
    count.textContent = `${selected.length} ${selected.length === 1 ? 'item' : 'items'}`;
    if (!selected.length) {
      list.replaceChildren(this.empty(collection ? 'Your collection starts here.' : 'A place for your maybes.', collection ? 'Choose Add items to pick from your Saved list.' : 'Open Tracer on a product page and choose Save to Tracer.'));
      return;
    }
    const counts = new Map<string, number>();
    for (const group of collections) {
      for (const id of group.itemIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    list.replaceChildren(...selected.map(item => this.itemRow(item, counts.get(item.id) ?? 0, collection)));
  }

  private renderHeading(allowTyping = false): void {
    const heading = this.options.app.querySelector<HTMLElement>('.items-heading h1');
    if (!heading) return;
    const view = this.view;
    const collection = typeof view === 'object' ? this.snapshot.collections.find(item => item.id === view.collectionId) : undefined;
    const name = collection?.name ?? (typeof view === 'object' ? 'Collection' : 'Your items');
    if (collection) heading.setAttribute('translate', 'no');
    else heading.removeAttribute('translate');
    heading.title = name;
    if (typeof view === 'object' && this.pendingHeadingId === view.collectionId) {
      heading.setAttribute('aria-label', name);
      if (!allowTyping || !collection) {
        heading.textContent = '';
        return;
      }
      this.pendingHeadingId = null;
      if (typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.typeHeading(heading, view.collectionId, name);
        return;
      }
    }
    if (typeof view === 'object' && this.typingHeadingId === view.collectionId && this.typingHeadingName === name) return;
    this.stopHeadingTyping();
    heading.removeAttribute('aria-label');
    heading.textContent = name;
  }

  private typeHeading(heading: HTMLElement, collectionId: string, name: string): void {
    const characters = Array.from(name);
    let position = 0;
    this.typingHeadingId = collectionId;
    this.typingHeadingName = name;
    heading.textContent = '';
    heading.classList.add('collection-title-typing');
    const tick = () => {
      position += 1;
      heading.textContent = characters.slice(0, position).join('');
      if (position < characters.length) {
        this.headingTimer = setTimeout(tick, Math.min(85, Math.max(28, 900 / characters.length)));
      } else {
        this.headingTimer = null;
        this.typingHeadingId = null;
        this.typingHeadingName = null;
        heading.classList.remove('collection-title-typing');
        heading.removeAttribute('aria-label');
      }
    };
    this.headingTimer = setTimeout(tick, 80);
  }

  private stopHeadingTyping(): void {
    if (this.headingTimer !== null) clearTimeout(this.headingTimer);
    this.headingTimer = null;
    this.typingHeadingId = null;
    this.typingHeadingName = null;
    this.options.app.querySelector('.items-heading h1')?.classList.remove('collection-title-typing');
  }

  private newButton(): HTMLButtonElement {
    const node = button('New collection', () => this.nameDialog());
    node.prepend(element('span', 'collection-plus'));
    node.firstElementChild!.innerHTML = plusSvg;
    return node;
  }
  private empty(title: string, copy: string): HTMLElement {
    const node = element('div', 'collections-empty');
    const icon = element('span', 'collections-empty-icon');
    icon.innerHTML = folderSvg;
    node.append(icon, element('h2', '', title), element('p', '', copy));
    return node;
  }
  private collectionCard(collection: ItemCollection): HTMLElement {
    const node = button('', () => { void this.show({ collectionId: collection.id }, true); }, 'collection-card');
    node.setAttribute('aria-label', `${collection.name}, ${collection.itemIds.length} ${collection.itemIds.length === 1 ? 'item' : 'items'}`);
    const preview = element('span', 'collection-cover');
    const ids = new Set(collection.itemIds);
    const products = this.snapshot.items.filter(item => ids.has(item.id) && item.imageUrl).slice(0, 3);
    if (products.length) {
      for (const product of products) {
        const img = element('img');
        img.src = product.imageUrl!;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => { img.hidden = true; });
        preview.append(img);
      }
    } else preview.innerHTML = folderSvg;
    const copy = element('span', 'collection-card-copy');
    copy.append(element('strong', '', collection.name), element('small', '', `${collection.itemIds.length} ${collection.itemIds.length === 1 ? 'item' : 'items'}`));
    node.append(preview, copy, element('span', 'collection-chevron', '›'));
    return node;
  }
  private itemRow(item: SavedItem, membershipCount: number, collection?: ItemCollection): HTMLElement {
    const row = element('article', 'saved-row');
    row.dataset.alert = String(item.monitoringStatus === 'price_dropped');
    this.options.renderProduct(row, item);
    const footer = element('footer');
    const open = element('a', 'collection-item-action collection-item-action-open');
    open.innerHTML = `<span class="collection-action-label">Open item</span>${openItemSvg}`;
    open.setAttribute('aria-label', `Open item: ${item.name}`);
    open.title = 'Open item';
    open.href = item.canonicalUrl;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    const organise = button('', () => this.membershipDialog(item), 'collection-button collection-item-action collection-item-action-organise');
    organise.innerHTML = `<span class="collection-action-label">Organise</span>${addToCollectionSvg}`;
    organise.setAttribute('aria-label', `Organise ${item.name} into collections`);
    organise.title = membershipCount ? `Organise · ${membershipCount} ${membershipCount === 1 ? 'collection' : 'collections'}` : 'Organise';
    organise.dataset.focusKey = item.id;
    const remove = button('', () => {
      remove.disabled = true;
      const task = collection
        ? this.options.request('REMOVE_ITEM', { id: collection.id, itemId: item.id })
        : this.options.watchlist('REMOVE', { id: item.id });
      void task.then(() => this.refresh()).catch(error => { if (this.visible) this.showError(error); remove.disabled = false; });
    }, 'collection-button collection-item-action collection-item-action-remove');
    remove.innerHTML = `<span class="collection-action-label">Remove</span>${removeItemSvg}`;
    remove.setAttribute('aria-label', `Remove ${item.name} from ${collection ? 'this collection' : 'Saved and all collections'}`);
    remove.title = collection ? 'Remove from collection' : 'Remove from Saved';
    footer.append(open, organise, remove);
    row.append(footer);
    return row;
  }

  private nameDialog(collection?: ItemCollection): void {
    const input = element('input', 'collection-name-input');
    input.id = 'collectionName';
    input.type = 'text';
    input.maxLength = collectionNameLimit;
    input.autocomplete = 'off';
    input.value = collection?.name ?? '';
    const label = element('label', 'collection-field-label', 'Collection name');
    label.htmlFor = input.id;
    const content = element('div', 'collection-name-fields');
    const limitHint = element('p', 'collection-dialog-error', `${collectionNameLimit} character limit reached.`);
    limitHint.id = 'collectionNameLimitHint';
    limitHint.setAttribute('role', 'status');
    const updateLimitHint = () => {
      limitHint.hidden = input.value.length < collectionNameLimit;
      if (limitHint.hidden) input.removeAttribute('aria-describedby');
      else input.setAttribute('aria-describedby', limitHint.id);
    };
    input.addEventListener('input', updateLimitHint);
    updateLimitHint();
    content.append(label, input, limitHint);
    this.openModal(collection ? 'Rename collection' : 'New collection', '', content, collection ? 'Save name' : 'Create collection', async () => {
      if (collection) await this.options.request('RENAME', { id: collection.id, name: input.value });
      else {
        const created = await this.options.request<ItemCollection>('CREATE', { name: input.value });
        this.view = { collectionId: created.id };
      }
      return true;
    });
    input.focus();
  }
  private deleteDialog(collection: ItemCollection): void {
    this.openModal('Delete collection?', `“${collection.name}” will be removed. Every item stays in Saved and in your other collections.`, element('div'), 'Delete collection', async () => {
      await this.options.request('DELETE', { id: collection.id });
      this.view = 'collections';
      return true;
    }, true);
  }

  private itemsDialog(collection: ItemCollection): void {
    const selected = new Set(collection.itemIds);
    const content = element('div', 'collection-picker-content');
    const search = element('input', 'collection-search');
    search.type = 'search';
    search.placeholder = 'Search saved items';
    search.setAttribute('aria-label', 'Search saved items');
    const choices = element('div', 'collection-choices');
    const selection = element('p', 'collection-field-hint');
    const update = () => { selection.textContent = `${selected.size} selected · Items stay in Saved.`; };
    const draw = () => {
      const query = search.value.trim().toLocaleLowerCase();
      const items = this.snapshot.items.filter(item => `${item.name} ${item.retailer}`.toLocaleLowerCase().includes(query));
      choices.replaceChildren(...items.map(item => this.choice(item.name, item.retailer + (item.currentPrice || item.savedPrice ? ` · ${formatMoney((item.currentPrice ?? item.savedPrice)!)}` : ''), item.id, selected, update, item.imageUrl, true)));
      if (!items.length) choices.append(element('p', 'collection-picker-empty', query ? 'No matching saved items.' : 'Save a product first, then add it here.'));
    };
    search.addEventListener('input', draw);
    update(); draw();
    content.append(search, choices, selection);
    this.openModal('Choose saved items', `Add to “${collection.name}”. You can include an item in more than one collection.`, content, 'Save items', async () => {
      await this.options.request('SET_ITEMS', { id: collection.id, itemIds: [...selected] });
      return true;
    });
    search.focus();
  }

  private membershipDialog(item: SavedItem): void {
    const selected = new Set(this.snapshot.collections.filter(group => group.itemIds.includes(item.id)).map(group => group.id));
    const choices = element('div', 'collection-choices');
    const drawChoice = (collection: ItemCollection) => this.choice(collection.name, `${collection.itemIds.length} ${collection.itemIds.length === 1 ? 'item' : 'items'}`, collection.id, selected);
    choices.append(...this.snapshot.collections.map(drawChoice));
    const empty = element('p', 'collection-picker-empty', 'Create your first collection below.');
    empty.hidden = this.snapshot.collections.length > 0;
    const content = element('div', 'collection-picker-content');
    const newGroup = element('div', 'collection-inline-create');
    const input = element('input');
    input.type = 'text'; input.maxLength = collectionNameLimit;
    input.placeholder = 'New collection name'; input.setAttribute('aria-label', 'New collection name');
    const create = button('Create', () => {
      const activeModal = this.modal;
      this.setModalBusy(true);
      void this.options.request<ItemCollection>('CREATE', { name: input.value }).then(collection => {
        if (this.modal !== activeModal) return;
        this.snapshot.collections.push(collection);
        selected.add(collection.id);
        choices.append(drawChoice(collection));
        empty.hidden = true;
        input.value = '';
        this.modalError('');
      }).catch(error => { if (this.modal === activeModal) this.modalError(error); }).finally(() => { if (this.modal === activeModal) { this.setModalBusy(false); input.focus(); } });
    });
    newGroup.append(input, create);
    content.append(choices, empty, newGroup, element('p', 'collection-field-hint', 'An item can live in more than one collection.'));
    this.openModal('Add to collections', '', content, 'Save collections', async () => {
      await this.options.request('SET_MEMBERSHIPS', { id: item.id, collectionIds: [...selected] });
      return true;
    });
  }

  private choice(name: string, subtitle: string, id: string, selected: Set<string>, change = () => {}, imageUrl?: string, hasProductInfo = false): HTMLElement {
    const label = element('label', 'collection-choice');
    const checkbox = element('input');
    checkbox.type = 'checkbox'; checkbox.value = id; checkbox.checked = selected.has(id);
    checkbox.addEventListener('change', () => { if (checkbox.checked) selected.add(id); else selected.delete(id); change(); });
    if (imageUrl) {
      const image = element('img'); image.loading = 'lazy'; image.src = imageUrl; image.alt = ''; image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => { image.hidden = true; });
      label.append(image);
    }
    const copy = element('span');
    const detail = element('small', '', subtitle);
    if (hasProductInfo) detail.setAttribute('translate', 'no');
    copy.append(element('strong', '', name), detail);
    label.append(copy, checkbox);
    return label;
  }

  private openModal(title: string, description: string, content: HTMLElement, confirm: string, submit: () => Promise<boolean>, danger = false): void {
    this.returnFocus = document.activeElement as HTMLElement | null;
    const overlay = element('div', 'collection-dialog-overlay');
    const dialog = element('form', 'collection-dialog');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'collectionDialogTitle');
    const heading = element('h2', '', title); heading.id = 'collectionDialogTitle';
    const error = element('p', 'collection-dialog-error'); error.id = 'collectionDialogError'; error.setAttribute('role', 'alert'); error.hidden = true;
    const actions = element('div', 'collection-dialog-actions');
    const cancel = button('Cancel', () => this.closeModal());
    const save = element('button', `collection-button ${danger ? 'collection-button-danger' : 'collection-button-primary'}`, confirm); save.type = 'submit';
    actions.append(cancel, save);
    dialog.append(heading);
    if (description) {
      const copy = element('p', 'collection-dialog-description', description);
      copy.id = 'collectionDialogDescription';
      dialog.setAttribute('aria-describedby', copy.id);
      dialog.append(copy);
    }
    dialog.append(content, error, actions);
    dialog.addEventListener('submit', event => {
      event.preventDefault();
      if (this.modalBusy) return;
      this.setModalBusy(true);
      void submit().then(async success => {
        if (!success || this.modal !== overlay || !this.visible) return;
        this.setModalBusy(false);
        this.closeModal(false);
        await this.show(this.view, false);
        this.focusReturn();
      }).catch(value => { if (this.modal === overlay) this.modalError(value); }).finally(() => { if (this.modal === overlay) this.setModalBusy(false); });
    });
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); if (!this.modalBusy) this.closeModal(); }
      if (event.key === 'Tab') {
        const nodes = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]')];
        const first = nodes[0]; const last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    overlay.append(dialog);
    this.modal = overlay;
    this.options.app.inert = true;
    document.body.append(overlay);
    (dialog.querySelector<HTMLElement>('input, button'))?.focus();
  }
  private setModalBusy(busy: boolean): void {
    this.modalBusy = busy;
    this.modal?.setAttribute('aria-busy', String(busy));
    this.modal?.querySelectorAll<HTMLInputElement | HTMLButtonElement>('button, input').forEach(node => { node.disabled = busy; });
  }
  private modalError(error: unknown): void {
    const node = this.modal?.querySelector<HTMLElement>('#collectionDialogError');
    if (!node) return;
    node.textContent = error instanceof Error ? error.message : String(error || '');
    node.hidden = !node.textContent;
  }
  private closeModal(focus = true): void {
    this.modal?.remove(); this.modal = null; this.modalBusy = false;
    this.options.app.inert = false;
    if (focus) this.focusReturn();
    if (this.dirty) { this.dirty = false; this.refresh(); }
  }
  private focusReturn(): void {
    if (this.returnFocus?.isConnected) this.returnFocus.focus();
    else {
      const key = this.returnFocus?.dataset.focusKey;
      const replacement = key ? [...this.options.list.querySelectorAll<HTMLElement>('[data-focus-key]')].find(node => node.dataset.focusKey === key) : null;
      const toolbarButton = [...this.toolbar.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === this.returnFocus?.textContent);
      (replacement ?? toolbarButton ?? this.toolbar.querySelector<HTMLElement>('button'))?.focus();
    }
  }
  private showError(error: unknown): void {
    this.notice.hidden = false;
    this.notice.textContent = error instanceof Error ? error.message : 'Couldn’t update your items. Please try again.';
  }
}
