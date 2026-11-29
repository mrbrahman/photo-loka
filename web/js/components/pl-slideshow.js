import { showConfirmDialog } from "../utils.mjs";
import sheet from "./styles/pl-slideshow.css" with { type: "css" };

class PlSlideshow extends HTMLElement {
  #data=[]; #startFrom; #buffer=1; #loop=false; #mode='default';
  #startIdx=[0,0]; #slideshowMode=false; #infoPanelOpen=false; #intervalId; #slideDuration=3;
  #closeWatcher; #trashPending=false; #trashTargetId=null;

  // TODO
  // slideshow pause button, exit button
  // ability to change slide duration in slideshow mode
  // mouseover features (TBD what to show?)
  // lock feature (need a new component for keypad)
  // general cleanup of code, naming of functions, route params etc

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div id="container">
        <div id="slides" >
        </div>
      </div>
    `;
  }

  constructor() {
    super().attachShadow({mode: 'open'}); // sets "this" and "this.shadowRoot"
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));

    if(this.data.length == 0){
      return;
    }

    // console.log(this.data)

    this.#paintSlides(this.startFrom);

    // Listen for nav events from pl-slide
    this.addEventListener('pl-nav-prev', () => this.#prev());
    this.addEventListener('pl-nav-next', () => this.#next());
    this.addEventListener('pl-slideshow-close-requested', this.#slideshowClosed);

    this.addEventListener('fullscreenchange', this.#slideshowToggle);
    this.addEventListener('pl-start-slideshow', ()=>{
      // if (document.fullscreenElement){
      //   document.exitFullscreen();
      // } else {
        this.requestFullscreen();
      // }
    });

    this.addEventListener('pl-info-panel-toggled', (evt) => {
      // Track info panel state for slideshow nav (next/prev carry it to new slide)
      this.#infoPanelOpen = evt.detail.open;
    });

    this.addEventListener('pl-slideshow-video-ended', ()=>{
      if(this.#slideshowMode && this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"')){
        this.#startTimer();
        this.#next();
      }
    })

    window.addEventListener('keydown', this.#handleRightArrow);
    window.addEventListener('keydown', this.#handleLeftArrow);
    window.addEventListener('keydown', this.#handleInfoKey);
    window.addEventListener('keydown', this.#handleDeleteKey);

    this.addEventListener('pl-slide-trash-requested', () => this.#requestTrash());

    this.#armCloseWatcher();

    // conditionally enable keyboard nav
    if(!this.shadowRoot.getElementById('slides').querySelector('[data-pos="-1"]')){
      window.removeEventListener('keydown', this.#handleLeftArrow);
    }
    if(!this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]')){
      window.removeEventListener('keydown', this.#handleRightArrow);
    }
  }

  #updateActiveSlideNav() {
    let slide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
    if (!slide) return;
    slide.hasNext = !!this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]');
    slide.hasPrev = !!this.shadowRoot.getElementById('slides').querySelector('[data-pos="-1"]');
  }

  // The confirm dialog is a separate element, so Escape in it also reaches this
  // CloseWatcher. Ignore it while the dialog is up (the watcher is single-use,
  // so re-arm it) so Escape cancels the dialog without closing the slideshow.
  #armCloseWatcher() {
    this.#closeWatcher?.destroy();
    this.#closeWatcher = new CloseWatcher();
    this.#closeWatcher.onclose = () => {
      if (this.#trashPending) {
        this.#armCloseWatcher();
        return;
      }
      this.#slideshowClosed();
    };
  }

  #slideshowToggle = () => {
    if(document.fullscreenElement){
      this.#slideshowMode = true;

      let slide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
      slide.slideshowMode = true;
      this.#startTimer();

    } else {
      this.#slideshowMode = false;

      let slide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
      slide.slideshowMode = false;
      this.#stopTimer();
    }
  }

  #startTimer() {
    this.#intervalId = setInterval(()=>{
      if(this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]')){
        this.#next()
      } else {
        document.exitFullscreen();
      }
    }, this.#slideDuration*1000);
  }

  // Paints the active slide for startFrom (item id) plus `buffer` slides on each
  // side. Clears any existing slides first, so it is also used to repaint after
  // an item is removed.
  #paintSlides(startFrom){
    this.shadowRoot.getElementById('slides').replaceChildren();

    if(startFrom){
      this.#startIdx = this.#getIndexOfK(this.data, startFrom);
    }

    console.log(`startIdx: ${this.#startIdx}`);

    let slide = this.#createSlide(this.#startIdx);
    slide.classList.add('active');
    slide.dataset.pos = 0;
    slide.dataset.idx = this.#startIdx.toString();
    slide.slideshowMode = this.#slideshowMode;
    this.shadowRoot.getElementById('slides').append(slide);
    if(slide.dataset.type.startsWith('video')){
      slide.play = true;
    }


    // paint subsequent slides first (assume the default direction is ltr)
    let currIdx = this.#startIdx;
    for(let i=1; i<=this.buffer; i++){

      let nextIdx = this.#nextIdx(currIdx);
      if(nextIdx){
        let nextSlide = this.#createSlide(nextIdx);
        nextSlide.classList.add('right');
        nextSlide.dataset.pos = i;
        nextSlide.dataset.idx = nextIdx.toString();
        this.shadowRoot.getElementById('slides').append(nextSlide);
        
        currIdx = nextIdx;
      } else {
        break;
      }
    }

    // now paint previous slides
    currIdx = this.#startIdx;
    for(let i=-1; i>=-this.buffer; i--){
      let prevIdx = this.#prevIdx(currIdx);
      if(prevIdx){
        let prevSlide = this.#createSlide(prevIdx);
        prevSlide.classList.add('left');
        prevSlide.dataset.pos = i;
        prevSlide.dataset.idx = prevIdx.toString();
        this.shadowRoot.getElementById('slides').append(prevSlide);

        currIdx = prevIdx;
      } else {
        break;
      }
    }

    // Set hasNext/hasPrev on the initial active slide
    this.#updateActiveSlideNav();
  }

  #stopTimer() {
    clearInterval(this.#intervalId);
  }

  #resetTimer() {
    this.#stopTimer();
    this.#startTimer();
  }


  #getCurrentItemId() {
    let active = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
    if (!active) return null;
    let idx = active.dataset.idx.split(',').map(Number);
    return this.data[idx[0]].items[idx[1]].data.id;
  }

  // DESIGN: Emits the current item's id so the parent (pl-gallery) can sync its
  // scroll position and update the URL. This is dispatched at the end of every
  // #next() and #prev() call. Uses composed:true to cross shadow DOM boundaries.
  #emitItemChanged() {
    this.dispatchEvent(new CustomEvent('pl-slideshow-item-changed', {
      composed: true, bubbles: true,
      detail: { currentItemId: this.#getCurrentItemId() }
    }));
  }

  // DESIGN: Includes currentItemId in the close event so the parent knows which
  // item was last viewed. Uses composed:true to cross shadow DOM boundaries.
  #slideshowClosed = ()=>{
    let emitClose = () => {
      this.dispatchEvent(new CustomEvent('pl-slideshow-closed', {
        composed: true, bubbles: true,
        detail: { currentItemId: this.#getCurrentItemId() }
      }));
    };

    // Close info panel first if open, wait for its transition (300ms), then close slideshow
    if (this.#infoPanelOpen) {
      let active = this.shadowRoot.querySelector('#slides [data-pos="0"]');
      if (active) active.infoPanelOpen = false;
      this.#infoPanelOpen = false;
      setTimeout(emitClose, 300);
    } else {
      emitClose();
    }
  }

  #handleRightArrow = (evt)=>{
    if(evt.key == "ArrowRight"){
      this.#next();

      if(this.#slideshowMode){
        this.#resetTimer();
      }
    }
  }

  #handleInfoKey = (evt) => {
    if (evt.key === 'i' || evt.key === 'I') {
      this.#infoPanelOpen = !this.#infoPanelOpen;
      let active = this.shadowRoot.querySelector('#slides [data-pos="0"]');
      if (active) active.infoPanelOpen = this.#infoPanelOpen;
    }
  }

  #handleDeleteKey = (evt) => {
    if (evt.key !== 'Delete') return;
    // Ignore while typing, e.g. in the info panel's description field
    let typing = evt.composedPath().some(el =>
      el.isContentEditable || /^(INPUT|TEXTAREA|SL-INPUT|SL-TEXTAREA)$/.test(el.tagName));
    if (typing) return;
    this.#requestTrash();
  }

  #handleLeftArrow = (evt)=>{
    if(evt.key == "ArrowLeft"){
      this.#prev();

      if(this.#slideshowMode){
        this.#resetTimer();
      }
    }
  }



  // Adapted from https://stackoverflow.com/a/16102526/8098748
  #getIndexOfK(arr, k) {
    for (var i = 0; i < arr.length; i++) {
      var index = arr[i].items.findIndex(e=>e.data.id==k);
      if (index > -1) {
        return [i, index];
      }
    }
  }

  #nextIdx(idx){
    let arr = this.data;

    if(arr[idx[0]].items[idx[1]+1]){
      return [idx[0], idx[1]+1];  // next item in the current album
    } else if(arr[idx[0]+1]) {
      return [idx[0]+1, 0]        // first item in the next album
    } else {
      if(this.#loop){
        return [0,0];             // first item of the first album
      }
      return undefined;
    }
  }

  #prevIdx(idx){
    let arr = this.data;
    
    if(arr[idx[0]].items[idx[1]-1]){
      return [idx[0], idx[1]-1];  // previous item in the current album
    } else if (arr[idx[0]-1]) {
      return [idx[0]-1, arr[idx[0]-1].items.length - 1] // last item in the previous album
    } else {
      if(this.#loop){
        return [this.data.length-1, this.data[this.data.length-1].items.length-1] // last item of the last album
      }
      return undefined;
    }
  }

  #createSlide(idx){
    let slide = Object.assign(document.createElement('pl-slide'), {
      albumname: this.data[idx[0]].album,
      item: this.data[idx[0]].items[idx[1]],
      mode: this.#mode
    });

    slide.dataset.type = this.data[idx[0]].items[idx[1]].data.type;

    return slide;
  }

  #next(){
    // first make DOM changes visible to user
    let activeSlide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
    if(activeSlide.dataset.type.startsWith('video')){
      activeSlide.play = false;
    }
    // Close info on outgoing slide first to destroy its CloseWatcher
    // before creating a new one on the incoming slide
    activeSlide.infoPanelOpen = false;

    activeSlide.classList.add('left');
    activeSlide.classList.remove('active');

    let nextSlide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]');
    nextSlide.classList.add('active');
    nextSlide.classList.remove('right');
    nextSlide.slideshowMode = this.#slideshowMode;
    nextSlide.infoPanelOpen = this.#infoPanelOpen;

    if(nextSlide.dataset.type.startsWith('video')){
      nextSlide.play = true;
      if(this.#slideshowMode){
        this.#stopTimer();
      }
    }

    // now make DOM changes that are not visibile to the user
    for(let i=-this.buffer; i<=this.buffer; i++){
      
      let slide = this.shadowRoot.getElementById('slides').querySelector(`[data-pos="${i}"]`);

      if(!slide){
        continue;
      }

      if(i == -this.buffer){
        // remove slide at the left
        slide.infoPanelOpen = false;
        slide.remove();
      } else {
        // adjust positions for the remaining
        slide.dataset.pos = i-1;

        // add a slide at the end, use the 'idx' from the slide previously at 'buffer' position
        if(i == this.buffer){
          let nextIdx = this.#nextIdx( slide.dataset.idx.split(',').map(x=>parseInt(x)) );
          
          if(nextIdx){
            let slide = this.#createSlide(nextIdx);
            slide.classList.add('right');
            slide.dataset.pos = this.buffer;
            slide.dataset.idx = nextIdx.toString();
            this.shadowRoot.getElementById('slides').append(slide);
          } else {
            // we've reached the end of slide show
          }
        }
      }
    } // for loop

    // update nav buttons on new active slide
    this.#updateActiveSlideNav();

    // update keyboard nav
    if(!this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]')){
      window.removeEventListener('keydown', this.#handleRightArrow);
    }
    if(this.shadowRoot.getElementById('slides').querySelector('[data-pos="-1"]')){
      window.addEventListener('keydown', this.#handleLeftArrow);
    }

    this.#emitItemChanged();
  }

  #prev(){
    // first make DOM changes visible to user
    let activeSlide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
    if(activeSlide.dataset.type.startsWith('video')){
      activeSlide.play = false;
    }
    // Close info on outgoing slide first to destroy its CloseWatcher
    // before creating a new one on the incoming slide
    activeSlide.infoPanelOpen = false;

    activeSlide.classList.add('right');
    activeSlide.classList.remove('active');

    let prevSlide = this.shadowRoot.getElementById('slides').querySelector('[data-pos="-1"]');
    prevSlide.classList.add('active');
    prevSlide.classList.remove('left');
    prevSlide.slideshowMode = this.#slideshowMode;
    prevSlide.infoPanelOpen = this.#infoPanelOpen;
    if(prevSlide.dataset.type.startsWith('video')){
      prevSlide.play = true;
    }

    // now make DOM changes that are not visibile to the user
    for(let i=this.buffer; i>=-this.buffer; i--){
      
      let slide = this.shadowRoot.getElementById('slides').querySelector(`[data-pos="${i}"]`);

      if(!slide){
        continue;
      }

      if(i == this.buffer){
        // remove slide at the right
        slide.infoPanelOpen = false;
        slide.remove();
      } else {
        // adjust positions for the remaining
        slide.dataset.pos = i+1;

        // add a slide at the end, use the 'idx' from the slide previously at 'buffer' position
        if(i == -this.buffer){
          let prevIdx = this.#prevIdx( slide.dataset.idx.split(',').map(x=>parseInt(x)) );
          
          if(prevIdx){
            let slide = this.#createSlide(prevIdx);
            slide.classList.add('left');
            slide.dataset.pos = -this.buffer;
            slide.dataset.idx = prevIdx.toString();
            this.shadowRoot.getElementById('slides').append(slide);
          } else {
            // we've reached the end of slide show
          }
        }
      }
    } // for loop

    // update nav buttons on new active slide
    this.#updateActiveSlideNav();

    // update keyboard nav
    if(!this.shadowRoot.getElementById('slides').querySelector('[data-pos="-1"]')){
      window.removeEventListener('keydown', this.#handleLeftArrow);
    }
    if(this.shadowRoot.getElementById('slides').querySelector('[data-pos="1"]')){
      window.addEventListener('keydown', this.#handleRightArrow);
    }

    this.#emitItemChanged();
  }

  // Id of the item that should become active once the current one is gone:
  // the next item, else the previous one, else null (it was the only item).
  #neighbourId() {
    let active = this.shadowRoot.getElementById('slides').querySelector('[data-pos="0"]');
    if (!active) return null;
    let idx = active.dataset.idx.split(',').map(Number);
    let n = this.#nextIdx(idx) ?? this.#prevIdx(idx);
    return n ? this.data[n[0]].items[n[1]].data.id : null;
  }

  // Asks for confirmation, then emits pl-slideshow-trash-requested. The parent
  // (pl-gallery) does the API call, removes the item from the shared album
  // data and then calls finishTrash().
  async #requestTrash() {
    // No dialog while auto-playing: it would not show over the fullscreen element
    if (this.#mode === 'trash' || this.#slideshowMode || this.#trashPending) return;
    let id = this.#getCurrentItemId();
    if (!id) return;

    this.#trashPending = true;
    let choice = await showConfirmDialog(
      'Move to trash',
      'Move this item to trash?',
      'Move to trash',
      'Cancel'
    );
    if (choice !== 1) {
      this.#trashPending = false;
      return;
    }

    this.#trashTargetId = this.#neighbourId();
    this.dispatchEvent(new CustomEvent('pl-slideshow-trash-requested', {
      composed: true, bubbles: true,
      detail: { id }
    }));
  }

  // Called by the parent once it has handled pl-slideshow-trash-requested.
  // ok=true: the item is trashed and already removed from this.data's album
  // arrays (they are shared with the gallery), so repaint around the neighbour.
  finishTrash(ok) {
    let target = this.#trashTargetId;
    this.#trashTargetId = null;
    this.#trashPending = false;
    if (!ok) return;

    // Albums emptied by the removal must not stay in the list
    this.#data = this.#data.filter(a => a.items.length > 0);

    if (!target || this.#data.length == 0) {
      // Nothing left to show
      this.dispatchEvent(new CustomEvent('pl-slideshow-closed', {
        composed: true, bubbles: true,
        detail: { currentItemId: null }
      }));
      return;
    }

    this.#paintSlides(target);
    if (this.#infoPanelOpen) {
      this.shadowRoot.querySelector('#slides [data-pos="0"]').infoPanelOpen = true;
    }

    // keep keyboard nav in sync with the new neighbours
    let slides = this.shadowRoot.getElementById('slides');
    window.removeEventListener('keydown', this.#handleLeftArrow);
    window.removeEventListener('keydown', this.#handleRightArrow);
    if (slides.querySelector('[data-pos="-1"]')) window.addEventListener('keydown', this.#handleLeftArrow);
    if (slides.querySelector('[data-pos="1"]')) window.addEventListener('keydown', this.#handleRightArrow);

    this.#emitItemChanged();
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.#handleRightArrow);
    window.removeEventListener('keydown', this.#handleLeftArrow);
    window.removeEventListener('keydown', this.#handleInfoKey);
    window.removeEventListener('keydown', this.#handleDeleteKey);
    this.#closeWatcher?.destroy();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    //implementation
  }

  adoptedCallback() {
    //implementation
  }

  // setters and getters
  set data(_){
    // data needs to be an array of arrays. Expecting [[album items], [album items]...]
    // TODO: validate? use Array.isArray
    this.#data = _;
  }
  get data(){
    return this.#data;
  }

  set startFrom(_){
    this.#startFrom = _;
  }
  get startFrom(){
    return this.#startFrom;
  }

  set buffer(_){
    this.#buffer = +_;
  }
  get buffer(){
    return this.#buffer;
  }

  set mode(_){
    this.#mode = _ || 'default';
  }
  get mode(){
    return this.#mode;
  }

  set loop(_){
    this.#loop = Boolean(_)
  }
  get loop(){
    return this.#loop;
  }

  get activeMediaRect() {
    let active = this.shadowRoot.querySelector('#slides [data-pos="0"]');
    return active?.mediaRect ?? null;
  }

  prepareForDismiss() {
    let active = this.shadowRoot.querySelector('#slides [data-pos="0"]');
    if (!active) return null;
    // Pause video
    if (active.dataset.type?.startsWith('video')) active.play = false;
    // Hide chrome
    active.hideChrome();
    // Remove black background
    let container = this.shadowRoot.getElementById('container');
    if (container) container.style.backgroundColor = 'transparent';
    return active.mediaRect;
  }

}

window.customElements.define('pl-slideshow', PlSlideshow);
