const neighbors = [1, -1, 2, -2]
const pageGap = 16
const defaultSize = { width: 612, height: 792 }

const textStyles = `
    html { overflow: hidden }
    body { display: flow-root; margin: 0; padding: 16px clamp(14px, 4vw, 40px);
        box-sizing: border-box; overflow-wrap: anywhere }
`

const viewport = doc => {
    const content = doc.querySelector('meta[name="viewport"]')?.content ?? ''
    const width = Number(/(?:^|,)width=([\d.]+)/.exec(content)?.[1])
    const height = Number(/(?:^|,)height=([\d.]+)/.exec(content)?.[1])
    return width > 0 && height > 0 ? { width, height } : defaultSize
}

export class PDFScroller extends HTMLElement {
    static observedAttributes = ['zoom']
    #root = this.attachShadow({ mode: 'closed' })
    #list = document.createElement('div')
    #slots = []
    #frames = new Map()
    #sizes = new Map()
    #estimate = defaultSize
    #resize = new ResizeObserver(() => this.render())
    #index = -1
    #reported = -1
    #raf = 0
    #turn = 0
    #styles = ''
    #closed = false
    #padding = document.createElement('div')

    constructor() {
        super()
        const styles = new CSSStyleSheet()
        styles.replaceSync(`
            :host { display: block; width: 100%; height: 100%; overflow: auto;
                overflow-anchor: none; overscroll-behavior: contain; outline: none }
            .pages { position: relative; min-width: 100%; width: max-content }
            .page { position: relative; overflow: hidden; margin-inline: auto; isolation: isolate }
            .page + .page { margin-top: ${pageGap}px }
            iframe { position: absolute; display: block; inset: 0; border: 0; transform-origin: top left }
            .error { display: grid; place-content: center; height: 100%; color: inherit; padding-inline: 1em }
        `)
        this.#root.adoptedStyleSheets = [styles]
        this.#list.className = 'pages'
        this.#root.append(this.#list)
        this.addEventListener('scroll', () => this.#onScroll(), { passive: true })
    }

    get scrolled() { return true }
    get index() { return this.#index }
    get atStart() { return this.#index <= 0 }
    get atEnd() { return this.#index >= this.#slots.length - 1 }

    open(book) {
        this.book = book
        this.original = book.pdfLayout !== 'text'
        const pages = document.createDocumentFragment()
        this.#slots = book.sections.map(() => {
            const slot = document.createElement('div')
            slot.className = 'page'
            pages.append(slot)
            return slot
        })
        this.#list.append(pages, this.#padding)
        this.#resize.observe(this)
        this.render()
    }

    attributeChangedCallback() {
        if (this.book) this.render()
    }

    #layout(index) {
        const width = this.clientWidth || 1
        const height = this.clientHeight || 1
        const slot = this.#slots[index]
        const frame = this.#frames.get(index)
        if (this.original) {
            const size = this.#sizes.get(index) ?? this.#estimate
            const zoom = this.getAttribute('zoom') ?? 'fit-width'
            const fitWidth = width / size.width
            const scale = zoom === 'fit-width' ? fitWidth
                : zoom === 'fit-page' ? Math.min(fitWidth, height / size.height) : Number(zoom)
            const factor = scale > 0 && Number.isFinite(scale) ? scale : fitWidth
            slot.style.width = `${size.width * factor}px`
            slot.style.height = `${Math.max(1, size.height * factor)}px`
            if (frame?.iframe) Object.assign(frame.iframe.style, {
                width: `${size.width}px`, height: `${size.height}px`, transform: `scale(${factor})`,
            })
        } else {
            const measure = Math.min(width, 860)
            slot.style.width = `${measure}px`
            const measured = this.#sizes.get(index)
            const pageHeight = measured?.width === measure ? measured.height : height
            slot.style.height = `${Math.max(1, pageHeight)}px`
            if (frame?.iframe) Object.assign(frame.iframe.style, {
                width: '100%', height: '100%',
            })
        }
    }

    #layoutPadding() {
        const height = this.#slots.at(-1)?.offsetHeight ?? 0
        this.#padding.style.height = `${Math.max(0, this.clientHeight - height)}px`
    }

    #preservePosition(callback) {
        const current = this.#slots[this.#index]
        if (!current) return callback()
        const start = current.offsetTop
        const height = current.offsetHeight
        const offset = this.scrollTop - start
        callback()
        const resized = offset > 0 && height > 0 ? offset * current.offsetHeight / height : offset
        this.scrollTop = current.offsetTop + resized
    }

    render() {
        if (!this.book || this.#closed) return
        this.#preservePosition(() => {
            for (let index = 0; index < this.#slots.length; index++) this.#layout(index)
            this.#layoutPadding()
        })
        for (const frame of this.#frames.values()) if (frame.doc) this.#measure(frame)
    }

    #measure(frame) {
        if (this.original || !frame.doc?.body || this.#frames.get(frame.index) !== frame) return
        const width = this.#slots[frame.index].offsetWidth
        const height = Math.max(48, Math.ceil(frame.doc.body.getBoundingClientRect().height))
        const existing = this.#sizes.get(frame.index)
        if (existing?.width === width && existing.height === height) return
        this.#preservePosition(() => {
            this.#sizes.set(frame.index, { width, height })
            this.#layout(frame.index)
            this.#layoutPadding()
        })
        frame.overlayer?.redraw()
    }

    #remove(index) {
        const frame = this.#frames.get(index)
        if (!frame) return
        this.#frames.delete(index)
        if (this.#reported === index) this.#reported = -1
        frame.observer?.disconnect()
        frame.iframe?.remove()
        frame.finish?.()
        this.#slots[index].replaceChildren()
        if (frame.loaded) this.book.sections[index].unload?.()
    }

    #mount(index) {
        if (this.#frames.has(index)) return this.#frames.get(index).ready
        const frame = { index }
        this.#frames.set(index, frame)
        const slot = this.#slots[index]
        const section = this.book.sections[index]
        const current = () => this.#frames.get(index) === frame
        frame.ready = (async () => {
            const src = await section.load()
            if (!current()) {
                if (!this.#frames.has(index)) section.unload?.()
                return
            }

            frame.loaded = true
            const iframe = frame.iframe = document.createElement('iframe')
            iframe.title = this.book.pageList?.[index]?.label ?? String(index + 1)
            iframe.setAttribute('sandbox', 'allow-same-origin')
            iframe.setAttribute('scrolling', 'no')
            iframe.setAttribute('part', 'filter')
            await new Promise(resolve => {
                frame.finish = resolve
                iframe.addEventListener('load', resolve, { once: true })
                iframe.src = src
                slot.replaceChildren(iframe)
                this.#layout(index)
            })
            frame.finish = null
            if (!current()) return
            const doc = frame.doc = iframe.contentDocument
            if (!doc?.body) throw new Error('PDF 页面无法显示。')

            if (this.original) {
                this.#preservePosition(() => {
                    const size = viewport(doc)
                    const first = this.#sizes.size === 0
                    this.#sizes.set(index, size)
                    if (first) {
                        this.#estimate = size
                        for (let page = 0; page < this.#slots.length; page++) this.#layout(page)
                    } else this.#layout(index)
                    this.#layoutPadding()
                })
            } else {
                frame.style = doc.createElement('style')
                this.#applyStyles(frame)
                doc.head.append(frame.style)
                frame.observer = new ResizeObserver(() => this.#measure(frame))
                frame.observer.observe(doc.body)
                this.#measure(frame)
            }
            this.dispatchEvent(new CustomEvent('load', { detail: { doc, index } }))
            this.dispatchEvent(new CustomEvent('create-overlayer', {
                detail: { doc, index, attach: overlayer => {
                    frame.overlayer = overlayer
                    doc.body.append(overlayer.element)
                    overlayer.redraw()
                } },
            }))
            return frame
        })().catch(error => {
            if (!current()) return
            frame.observer?.disconnect()
            frame.iframe?.remove()
            frame.iframe = frame.doc = null
            if (frame.loaded) section.unload?.()
            frame.loaded = false
            frame.failed = true
            const notice = document.createElement('div')
            notice.className = 'error'
            notice.textContent = '这一页暂时无法显示。'
            slot.replaceChildren(notice)
            console.warn(error)
        })
        return frame.ready
    }

    #applyStyles(frame) {
        frame.style.textContent = textStyles + (Array.isArray(this.#styles) ? this.#styles.join('\n') : this.#styles)
    }

    setStyles(styles) {
        this.#styles = styles
        if (this.original) return
        for (const frame of this.#frames.values()) {
            if (!frame.style) continue
            this.#applyStyles(frame)
            this.#measure(frame)
            frame.overlayer?.redraw()
        }
    }

    #visibleIndex() {
        const probe = this.scrollTop + Math.min(28, this.clientHeight / 10)
        let left = 0
        let right = this.#slots.length - 1
        while (left < right) {
            const middle = Math.ceil((left + right) / 2)
            if (this.#slots[middle].offsetTop <= probe) left = middle
            else right = middle - 1
        }
        return left
    }

    #onScroll() {
        if (this.#raf || this.#closed) return
        this.#raf = requestAnimationFrame(() => {
            this.#raf = 0
            const index = this.#visibleIndex()
            if (index !== this.#index) void this.#activate(index, 'scroll')
        })
    }

    async #activate(index, reason, target) {
        if (!this.#slots[index] || this.#closed) return
        const turn = ++this.#turn
        this.#index = index
        if (target) this.scrollTop = this.#slots[index].offsetTop
        for (const [existing, frame] of this.#frames) {
            if (Math.abs(existing - index) > 2 || (existing === index && frame.failed)) this.#remove(existing)
        }
        const frame = await this.#mount(index)
        if (turn !== this.#turn || this.#closed) return
        if (target && frame) this.#goToAnchor(frame, target)
        if (this.#reported !== index) {
            this.#reported = index
            const range = frame ? frame.doc.createRange() : null
            if (range) range.selectNodeContents(frame.doc.querySelector('[data-pdf-text]') ?? frame.doc.body)
            this.dispatchEvent(new CustomEvent('relocate', { detail: { reason, range, index, fraction: 0, size: 1 } }))
        }
        void this.#loadNeighbors(index, turn)
    }

    async #loadNeighbors(index, turn) {
        for (const offset of neighbors) {
            if (turn !== this.#turn || this.#closed) return
            if (this.#slots[index + offset]) await this.#mount(index + offset)
        }
    }

    #goToAnchor(frame, { anchor, select }) {
        this.scrollTop = this.#slots[frame.index].offsetTop
        if (typeof anchor !== 'function') return
        const range = anchor(frame.doc)
        const rect = range?.getBoundingClientRect?.()
        if (rect?.height) {
            const box = frame.iframe.getBoundingClientRect()
            this.scrollTop += Math.max(0, rect.top * box.height / frame.iframe.clientHeight - 20)
            if (this.scrollWidth > this.clientWidth) {
                const left = box.left - this.getBoundingClientRect().left + this.scrollLeft
                this.scrollLeft = Math.max(0, left + rect.left * box.width / frame.iframe.clientWidth - 20)
            }
        }
        if (select && range instanceof frame.doc.defaultView.Range) {
            const selection = frame.doc.getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
        }
    }

    async goTo(target) {
        const resolved = await target
        if (resolved) return this.#activate(resolved.index, 'page', resolved)
    }

    async next(distance) {
        if (typeof distance === 'number') this.scrollBy({ top: distance })
        else return this.goTo({ index: this.#index + 1 })
    }

    async prev(distance) {
        if (typeof distance === 'number') this.scrollBy({ top: -distance })
        else return this.goTo({ index: this.#index - 1 })
    }

    focusView() {
        this.#frames.get(this.#index)?.doc?.defaultView?.focus()
    }

    getContents() {
        return [...this.#frames.values()]
            .filter(frame => frame.doc)
            .sort((a, b) => Math.abs(a.index - this.#index) - Math.abs(b.index - this.#index))
            .map(({ doc, index, overlayer }) => ({ doc, index, overlayer }))
    }

    destroy() {
        this.#closed = true
        cancelAnimationFrame(this.#raf)
        this.#resize.disconnect()
        for (const index of this.#frames.keys()) this.#remove(index)
    }
}

customElements.define('foliate-pdf-scroller', PDFScroller)
