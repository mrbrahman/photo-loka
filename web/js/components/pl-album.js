
// <pl-album album-name='Album 1' width=1000 gutterspace=4 paintlayout width=500 data="[{id: 1, ar:1}, {id:2, ar: 1.33}, {id:5, ar:0.82}]"></pl-album>

import { formatTimeWindow } from '../album-path.mjs';

import sheet from "./styles/pl-album.css" with { type: "css" };

class PlAlbum extends HTMLElement {
  
  #width; #paint_layout = false; #gutterspace = 4; #data; #albumName;
  #album_date = '';
  // Fixed in CSS (pl-album-name.css :host { height: 36px }). Keep this in
  // sync with that value - it's used in layout math to leave room for the
  // sticky header above the thumbs.
  #album_name_height = 36; #album_height; #readOnly = false; #collectionId = null;
  #placeholderText = '';
  // Layout mode: 'aspect' (justified, aspect-ratio preserving) or 'square'
  // (uniform square grid, used on mobile viewports). Both modes populate the
  // same item.layout shape (width/height/trX/trY/offsetHeight) so the
  // gallery's hit-testing, drag-select sweep, and scroll helpers work
  // unchanged in either mode.
  #layoutMode = 'aspect';
  // Fixed column count for the square grid (mobile only).
  #squareCols = 3;

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div id="container">
      </div>
    `;
  }
  
  static get observedAttributes() {
    return ['paint_layout','album-name','width','gutterspace','data','data_src'];
  }
  
  constructor() {
    super().attachShadow({mode: 'open'}); // sets "this" and "this.shadowRoot"
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }
  
  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));
    
    // paint album name
    this.#paintName();
    
    // calculate album layout
    this.#doLayout();

    // paint album only if paint_layout is set
    if(this.#paint_layout){
      this.#paintLayout();
    } else {
      // painting of layout will selectively happen from the wrapper, so not doing anything here
    }

    this.#updateAlbumSelect();

    this.shadowRoot.querySelector('pl-album-name')
      .addEventListener('r3-select-all-clicked', (evt)=>this.#handleSelectAll(evt.detail.select), true)
    ;

    this.shadowRoot.getElementById('container')
      .addEventListener('r3-item-selected', this.#handleItemSelected, true);

  }
  
  attributeChangedCallback(name, oldValue, newValue) {
    switch(name){
      case 'paint_layout':
        this.paint_layout = newValue == null ? false : true;
        break;
      case 'album-name':
        this.albumName = newValue;
        break;
      case 'data':
        this.data = JSON.parse(newValue)
        break;
      case 'width':
        this.width = newValue;
        break;
      case 'gutterspace':
        this.gutterspace = newValue;
        break;
    }
  }

  disconnectedCallback() {
    // nothing to do
  }

  #handleSelectAll = (isSelected)=>{
    let selectedItems = [];

    // # First select all items in the album
    this.data.forEach(item=>{
      if(item.elem){
        if(item.elem.selected == isSelected){
          // item is already in the target state, nothing to do
        } else {
          item.elem.selected = isSelected;
          item.layout.selected = isSelected;
          selectedItems.push(item);
        }
      } else {
        // the item is not in DOM yet, save the state in layout
        if(item.layout.selected == isSelected){
          // item is already in the target state, nothing to do
        } else {
          item.layout.selected = isSelected;
          selectedItems.push(item);
        }
      }
    });

    this.dispatchEvent( new CustomEvent('pl-album-item-selected', {
      detail: {
        selectAlbum: this.shadowRoot.querySelector('pl-album-name').albumName,
        selected: isSelected,
        selectedItems
      }
    }) );

  }

  #updateAlbumSelect(){
    // get distinct values of array found at https://stackoverflow.com/a/14438954/8098748
    let albumItemsDistinctSelected = [... new Set( this.data.map(item=> !!item.layout.selected) )];

    let plAlbumName = this.shadowRoot.querySelector('pl-album-name');
    
    if(albumItemsDistinctSelected.length > 1){
      plAlbumName.albumSelectedValue = 'some';
    } else {
      if (albumItemsDistinctSelected[0] == true){
        plAlbumName.albumSelectedValue = 'all';
      } else {
        plAlbumName.albumSelectedValue = 'none';
      }
    }
  }

  #handleItemSelected = (evt)=>{
    // #1 Sync layout.selected so it stays the single source of truth
    let matchingItems = this.data.filter(x=>x.data.id==evt.target.id);
    for (let item of matchingItems) item.layout.selected = evt.target.selected;

    // #2 Update the album-level select indicator (reads layout.selected)
    this.#updateAlbumSelect();

    // #3 create an event and pass it to gallery, which will be used in pl-gallery-controls
    this.dispatchEvent( new CustomEvent('pl-album-item-selected', {
      detail: {
        selectAlbum: this.shadowRoot.querySelector('pl-album-name').albumName,
        selected: evt.target.selected,
        selectedItems: matchingItems
      }
    }) );
  }

  // Set the selection state of a single item by id (used by the gallery's
  // drag-select sweep). Idempotent: if the item is already in the target
  // state, does nothing and returns false (so the gallery does not
  // double-count). On a real change, syncs layout.selected + the thumb
  // element, updates the album indicator, dispatches the same
  // pl-album-item-selected event as a checkbox click, and returns true.
  setItemSelectedById(id, selected){
    let item = this.data.find(x=>x.data.id==id);
    if(!item) return false;
    if(!!item.layout.selected === !!selected) return false; // no change

    item.layout.selected = selected;
    // Update the live thumb element if it is currently painted (setting
    // .selected does not fire an event, per pl-thumb's setter contract).
    if(item.elem) item.elem.selected = selected;

    this.#updateAlbumSelect();

    this.dispatchEvent( new CustomEvent('pl-album-item-selected', {
      detail: {
        selectAlbum: this.shadowRoot.querySelector('pl-album-name').albumName,
        selected: selected,
        selectedItems: [item]
      }
    }) );
    return true;
  }
  
  #deleteItem(itemIdx){
    // if an item from this album is deleted, 
    // 1. remove references to the item,
    // 2. recompute album layout, 
    // 3. and if height has changed, dispatch an event
    let item = this.data[itemIdx];

    if(item.elem && item.elem.isConnected){
      // Capture elem in a local before the setTimeout fires. The move flow
      // in pl-gallery clears item.elem to undefined synchronously after
      // deleteSelectedItems returns (so target-album rendering creates a
      // fresh element), which would otherwise leave the timeout reading
      // 'remove' on undefined.
      let elemToRemove = item.elem;
      elemToRemove.style.transform += " scale(0)";
      setTimeout(() => {
        elemToRemove.remove();
      }, 100);
    }

    // remove element from the list
    this.data.splice(itemIdx, 1);
  }

  #performLayoutChangesIfNeeded(){
    // check if album is empty
    if (this.data.length == 0){
      let albumEmptyEvent = new Event('pl-album-empty');
      this.dispatchEvent(albumEmptyEvent);

      return; // nothing else to do here
    }

    // album is not empty, re-calc layout and tell the wrapper to repaint

    // re-calc layout
    this.#doLayout();

    // paint album only if paint_layout is set
    if(this.#paint_layout){
      this.#paintLayout();
    } else {
      // painting of layout will selectively happen from the wrapper, so not doing anything here
    }

    // recompute time window since min/max items may have changed
    this.#refreshTimeWindow();

    // Always fire, even if album_height is unchanged. Items after a deleted one
    // shift position without changing the height (e.g. a row is still partly
    // full), and with selective painting the wrapper pl-gallery is what moves
    // the thumbs to their new positions. Firing only on a height change left a
    // hole where the item was until the next scroll.
    this.dispatchEvent(new Event('pl-album-layout-changed'));
  }

  unselectSelectedItems(){
    this.data.forEach(item=>{
      item.layout.selected = false;
      if(item.elem && item.elem.selected) item.elem.selected = false;
    });

    // save a few CPU cycles by directly setting to 'none',
    // rather than calling #updateAlbumSelect
    this.shadowRoot.querySelector('pl-album-name').albumSelectedValue = 'none';
  }

  changeRatingSelectedItems(newRating) {
    this.data.forEach(item=>{
      if(!item.layout.selected) return;

      // update data
      item.data.rating = newRating;

      // update element if one was created
      if(item.elem){
        // there is no listener on the rating element, so we can 
        // safely update here
        item.elem.rating = newRating;
      }
    })
  }

  deleteSelectedItems(){
    // since we remove the items of the array as we're reading the array, 
    // the index of the array changes
    // hence read the array backwards :-)
    // https://stackoverflow.com/a/9882349/8098748
    let deletedCnt = 0;

    let i = this.data.length;
    while(i--){
      if(this.data[i].layout.selected){
        // remove from album
        this.#deleteItem(i);
        deletedCnt++;
      }
    };

    if(deletedCnt > 0){
      this.#updateAlbumSelect();
    }

    this.#performLayoutChangesIfNeeded();
  }

  // Delete items whose data.id is in the given Set, regardless of selection
  // state. Used by the gallery's per-day move flow where some items moved
  // successfully and others failed - we only remove the successful ones.
  deleteItemsByIds(idSet){
    if (!idSet || idSet.size === 0) return;
    let deletedCnt = 0;

    let i = this.data.length;
    while(i--){
      if (idSet.has(this.data[i].data.id)){
        this.#deleteItem(i);
        deletedCnt++;
      }
    }

    if (deletedCnt > 0){
      this.#updateAlbumSelect();
    }
    this.#performLayoutChangesIfNeeded();
  }

  
  // Layout-density breakpoints (album rendered width, px). The justified
  // (aspect) layout uses these to decide how tightly to pack rows -- narrower
  // widths (phones) pack fewer, larger thumbs; wider widths pack more. These
  // are about visual density at a given width and are unrelated to the
  // gallery's MOBILE_MAX_WIDTH feature toggle (which keys off viewport width).
  static LAYOUT_WIDTH_PHONE = 640;
  static LAYOUT_WIDTH_TABLET = 1280;
  static LAYOUT_WIDTH_DESKTOP = 1920;

  #getMinAspectRatio(){
    if (this.width <= PlAlbum.LAYOUT_WIDTH_PHONE) {
      return 1.5;
    } else if (this.width <= PlAlbum.LAYOUT_WIDTH_TABLET) {
      return 4;
    } else if (this.width <= PlAlbum.LAYOUT_WIDTH_DESKTOP) {
      return 5;
    }
    return 6;
  }

  #getMinThumbWidth(){
    if (this.width <= PlAlbum.LAYOUT_WIDTH_PHONE) {
      return 120;
    } else if (this.width <= PlAlbum.LAYOUT_WIDTH_TABLET) {
      return 120;
    } else if (this.width <= PlAlbum.LAYOUT_WIDTH_DESKTOP) {
      return 130;
    }
    return 140;
  }
  
  #flushRow(row, rowAspectRatio, minAspectRatio, trX, trY, isLastRow){
    // clamp only the last row to prevent it from being absurdly tall
    if (isLastRow) rowAspectRatio = Math.max(rowAspectRatio, minAspectRatio);

    let totalWidthOfImages = this.width - (this.gutterspace * row.length-1) - this.gutterspace * 2;
    let rowHeight = totalWidthOfImages / rowAspectRatio;

    // add gutter space to the Y axis
    trY += this.gutterspace;

    // create layout objects for all entries in this row
    for(let r of row){
      trX += this.gutterspace;

      let o = {
        id: r.data.id,
        width: r.data.ar * rowHeight,
        height: rowHeight,
        offsetHeight: trY, // will be useful when painting
        trX: trX + 'px',
        trY: trY + 'px'
      };

      // update layout
      r.layout = o;

      trX += r.data.ar * rowHeight; // add the current element width
    }

    trY += rowHeight;
    return trY;
  }

  // Dispatch to the layout for the current mode. Both layouts populate the
  // same item.layout shape (width/height/trX/trY/offsetHeight) so all gallery
  // geometry consumers (hit-testing, sweep, getThumbRect, scrollToItem) work
  // unchanged regardless of mode.
  #doLayout(){
    if (this.#layoutMode === 'square') {
      this.#doSquareLayout();
    } else {
      this.#doAspectLayout();
    }
  }

  // Justified, aspect-ratio-preserving layout (pig.js style): items flow into
  // rows whose height is chosen so each row fills the width while keeping every
  // item's original aspect ratio. Used on desktop and as the pinch "zoom in"
  // mode on mobile.
  #doAspectLayout(){
    let minAspectRatio = this.#getMinAspectRatio(), minThumbWidth = this.#getMinThumbWidth(),
      row = [], rowAspectRatio = 0, minAR = Infinity,
      trX = 0, trY = this.album_name_height;

    this.data.forEach((d,i)=>{
      row.push(d);
      rowAspectRatio += d.data.ar;
      minAR = Math.min(minAR, d.data.ar);

      // check if adding this item would cramp the row
      let isCramped = false;
      if (row.length > 1) {
        let tentativeTotalWidth = this.width - (this.gutterspace * row.length-1) - this.gutterspace * 2;
        let tentativeRowHeight = tentativeTotalWidth / rowAspectRatio;
        isCramped = minAR * tentativeRowHeight < minThumbWidth;
      }

      if (rowAspectRatio >= minAspectRatio || i+1 == this.data.length || isCramped){
        if (isCramped) {
          // flush row WITHOUT the current item
          row.pop();
          rowAspectRatio -= d.data.ar;

          trY = this.#flushRow(row, rowAspectRatio, minAspectRatio, 0, trY, false);

          // start new row with the current item
          row = [d];
          rowAspectRatio = d.data.ar;
          minAR = d.data.ar;

          // check if this item alone fills a row
          if (rowAspectRatio >= minAspectRatio || i+1 == this.data.length) {
            trY = this.#flushRow(row, rowAspectRatio, minAspectRatio, 0, trY, i+1 == this.data.length);
            row = [];
            rowAspectRatio = 0;
            minAR = Infinity;
          }
        } else {
          trY = this.#flushRow(row, rowAspectRatio, minAspectRatio, 0, trY, i+1 == this.data.length);
          row = [];
          rowAspectRatio = 0;
          minAR = Infinity;
        }
      }
    });

    this.album_height = trY;
    this.shadowRoot.getElementById('container').style.height = this.album_height+'px';
  }

  // Uniform square-grid layout used on mobile viewports. Every cell is the
  // same square size; #squareCols cells per row. Populates the same
  // item.layout shape as #doAspectLayout so all gallery geometry consumers
  // (hit-testing, sweep, getThumbRect, scrollToItem) work unchanged. Since the
  // served thumbnail keeps its real aspect ratio, pl-thumb crops it to the
  // square cell via object-fit:cover.
  #doSquareLayout(){
    let cols = this.#squareCols;
    let gutter = this.gutterspace;
    // Total width minus outer gutters (both edges) and inter-cell gutters.
    let usable = this.width - gutter * 2 - gutter * (cols - 1);
    let cell = usable / cols;

    // First row starts one gutter below the sticky album-name header, mirroring
    // how #flushRow adds a leading gutter before the first justified row.
    let top0 = this.album_name_height + gutter;

    this.data.forEach((d, i) => {
      let col = i % cols;
      let rowIdx = Math.floor(i / cols);
      let trX = gutter + col * (cell + gutter);
      let cellTop = top0 + rowIdx * (cell + gutter);

      d.layout = {
        id: d.data.id,
        width: cell,
        height: cell,
        offsetHeight: cellTop,
        trX: trX + 'px',
        trY: cellTop + 'px'
      };
    });

    let rows = Math.ceil(this.data.length / cols);
    // header + leading gutter + rows of cells (with inter-row gutters) +
    // trailing gutter, matching the justified layout's bottom padding.
    this.album_height = rows > 0
      ? top0 + rows * cell + (rows - 1) * gutter + gutter
      : this.album_name_height;
    this.shadowRoot.getElementById('container').style.height = this.album_height+'px';
  }

  redoLayout = ()=>this.#doLayout();

  selectivelyPaintLayout(bufferTop, bufferBottom, albumTop){

    this.data.forEach(x=>{

      let thumbTop = albumTop + x.layout.offsetHeight, thumbBottom = thumbTop + x.layout.height;
      
      // add/remove/leave as is from DOM as appropriate
      if ((thumbTop    >= bufferTop && thumbTop    <= bufferBottom) ||
          (thumbBottom >= bufferTop && thumbBottom <= bufferBottom))
      {
        // album is within the boundaries
        this.#paintItem(x);
      } else {
        // item is not within boundaries

        // remove the item from DOM if present
        if(x.elem !== undefined){
          // Preserve selection state before removing -- the gallery tracks
          // selected items independently, and when the element is recreated
          // on scroll-back it must reflect the same state.
          x.layout.selected = x.elem.selected;
          // remove element in shadow dom
          x.elem.remove();
          x.elem = undefined;
        }
      }
      
    })
  }

  #paintLayout(){
    this.data.forEach(x=>{
      this.#paintItem(x);
    });
  }

  #paintItem(x){
    if(x.elem == undefined){
      // create element in dom
      let elem = Object.assign(document.createElement('pl-thumb'), {
        id: x.data.id,
        width: x.layout.width,
        height: x.layout.height,
        rating: x.data.rating,
        type: x.data.type,
        dur: x.data.dur,
        hasGps: x.data.hasGps,
        hasDesc: x.data.hasDesc,
        hasTags: x.data.hasTags,
        selected: x.layout.selected ? x.layout.selected : false,
        squareMode: this.#layoutMode === 'square'
      });
      elem.style.transform = `translate(${x.layout.trX},${x.layout.trY})`
      
      // keep reference in this.data
      x.elem = elem;
      
      this.shadowRoot.getElementById('container').appendChild(elem);

    } else if (!x.elem.isConnected){
      // the thumb was removed, but element (class) was found - just append the element back into the DOM
      this.shadowRoot.getElementById('container').appendChild(x.elem);

    } else {
      // just update the new position (for resize / delete events)
      x.elem.width = x.layout.width;
      x.elem.height = x.layout.height;
      x.elem.style.transform = `translate(${x.layout.trX},${x.layout.trY})`;
    }
  }

  #paintName(){
    let a = document.createElement('pl-album-name');
    a.albumName = this.albumName;
    a.albumDate = this.#album_date;
    a.readOnly = this.readOnly;
    a.collectionId = this.#collectionId;
    a.placeholderText = this.#placeholderText;
    a.timeWindow = formatTimeWindow(this.data || []);
    a.style.height = this.album_name_height + 'px';

    this.shadowRoot.getElementById('container').appendChild(a);
  }

  // Recompute and repaint the time window after items are added/removed.
  #refreshTimeWindow() {
    let nameEl = this.shadowRoot.querySelector('pl-album-name');
    if (nameEl) nameEl.timeWindow = formatTimeWindow(this.data || []);
  }

  // boilerplate
  get paint_layout(){
    return this.#paint_layout;
  }
  set paint_layout(_){
    this.#paint_layout = _;
  }

  get albumName(){
    return this.#albumName;
  }
  set albumName(_){
    this.#albumName = _;
    // Reflect to the album-name attribute (guarded to avoid re-triggering
    // attributeChangedCallback). Keeps the DOM self-describing in the
    // inspector and correct after a rename.
    let attrVal = _ == null ? '' : String(_);
    if (this.getAttribute('album-name') !== attrVal) {
      this.setAttribute('album-name', attrVal);
    }
    // Keep the child label in sync when connected (a rename updates the
    // visible name without a full album rebuild).
    if (this.isConnected) {
      let nameEl = this.shadowRoot.querySelector('pl-album-name');
      if (nameEl) nameEl.albumName = _;
    }
  }
  
  get width(){
    return this.#width;
  }
  set width(_){
    this.#width = +_;
  }

  get gutterspace(){
    return this.#gutterspace;
  }
  set gutterspace(_){
    this.#gutterspace = +_;
  }

  get data(){
    return this.#data;
  }
  set data(_){
    // create a placeholder for the element
    // this will be further updated with the layout and actual element reference
    this.#data = _;
  }

  get album_name_height(){
    return this.#album_name_height;
  }
  set album_name_height(_){
    this.#album_name_height = +_;
  }

  get album_height(){
    return this.#album_height;
  }
  set album_height(_){
    this.#album_height = +_;
  }

  get readOnly() { return this.#readOnly; }
  set readOnly(_) { this.#readOnly = Boolean(_); }

  get collectionId() { return this.#collectionId; }
  set collectionId(_) { this.#collectionId = _ || null; }

  get placeholderText() { return this.#placeholderText; }
  set placeholderText(_) { this.#placeholderText = _ || ''; }

  get album_date() { return this.#album_date; }
  set album_date(_) { this.#album_date = _ || ''; }

  get layoutMode() { return this.#layoutMode; }
  set layoutMode(_) {
    let newMode = _ === 'square' ? 'square' : 'aspect';
    if (newMode === this.#layoutMode) return;
    this.#layoutMode = newMode;
    if (!this.isConnected) return;
    // Recompute geometry for the new mode. Positioning/sizing of painted
    // thumbs is handled by the gallery's #selectivelyPaintAlbums() pass right
    // after this (via #paintItem's update branch, same as resize). We only set
    // squareMode here because that flag is not touched by that update branch.
    this.#doLayout();
    for (let item of this.data) {
      if (item.elem) item.elem.squareMode = (newMode === 'square');
    }
  }
  
}

customElements.define('pl-album', PlAlbum);

