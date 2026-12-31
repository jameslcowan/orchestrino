// Review is a read-only stage. Keep the three stored task lane IDs unchanged.
export const stages = [
  { lane:0, name:"To do" }, { lane:1, name:"In progress", short:"Active" },
  { lane:null, name:"Review" }, { lane:2, name:"Done" }
]

export function columns({ cards, native }) {
  const lists = stages.map(() => [])
  for (const card of cards) {
    const stage = card.run?.state === "review" ? 2 : card.lane === 2 ? 3 : card.lane
    lists[stage].push({ key:card.id, task:card, title:card.title, updated:card.updated })
  }
  for (const run of native || []) {
    const complete = run.status === "completed" && run.workers.every(w => w.status === "completed" && !w.partial)
    const stage = run.status === "running" ? 1 : complete ? 3 : 2
    lists[stage].push({ key:"native-" + run.id, report:run, title:run.title || "Native swarm", updated:run.updatedAt })
  }
  return lists.map(list => list.sort((a,b) => b.updated - a.updated))
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches
const ease = "cubic-bezier(.2,.72,.18,1)"
const rect = el => el.getBoundingClientRect()
const center = box => box.left + box.width / 2
const visible = (box, area) => center(box) >= area.left && center(box) <= area.right &&
  box.top < Math.min(innerHeight,area.bottom) - 12 && box.bottom > Math.max(0,area.top) + 12

// A normal transform clips at each column's scroll boundary. Fly an inert copy
// above the columns and let the real card own its final layout and keyboard focus.
function fly(move, start, end, toCard, onCancel) {
  const { card, old } = move
  const copy = old.cloneNode(true)
  copy.inert = true
  copy.setAttribute("aria-hidden", "true")
  copy.classList.add("flight")
  Object.assign(copy.style, { left:start.left+"px", top:start.top+"px", width:start.width+"px" })
  document.body.append(copy)
  const dx = toCard ? end.left-start.left : center(end)-center(start)
  const dy = toCard ? end.top-start.top : end.top+end.height/2-start.top-start.height/2
  const options = {duration:530,easing:"cubic-bezier(.32,.04,.14,1)"}
  const animation = copy.animate([
    {transform:"translate(0,0) scale(1)",opacity:1},
    {transform:"translate("+dx*.48+"px,"+(dy*.48-24)+"px) rotate(-1.4deg) scale("+(toCard ? 1.025 : .78)+")",offset:.45,opacity:1},
    {transform:"translate("+dx+"px,"+dy+"px) scale("+(toCard ? .99 : .14)+")",opacity:0}
  ],options)
  const arrival = toCard && card.animate([
    {opacity:0}, {opacity:0,offset:.43}, {opacity:1,transform:"translateY(-4px)",offset:.85},
    {opacity:1,transform:"none"}
  ],options)
  const clear = () => { copy.remove(); animation.cancel(); if (arrival) arrival.cancel() }
  onCancel.addEventListener("abort",clear,{once:true})
  animation.finished.then(clear,clear)
}

export function kanban(rail, tabs, create, draw, announce) {
  const lanes = stages.map((stage,i) => {
    const lane = create(stage,i)
    rail.append(lane)
    const tab = document.createElement("button")
    tab.append(stage.short || stage.name, document.createElement("span"))
    tab.onclick = () => jump(i)
    tabs.append(tab)
    return {lane, tab, list:lane.querySelector(".stack"), count:lane.querySelector("h3 span")}
  })
  let selected, requested, initial, flights, entries = new Map()
  const cancel = () => flights?.abort()
  const position = i => lanes[i].lane.offsetLeft - lanes[0].lane.offsetLeft
  function jump(i, card, instant = false) {
    const behavior = instant || reduced() ? "instant" : "smooth"
    requested = i
    rail.scrollTo({left:position(i),behavior})
    locate()
    const {list} = lanes[i]
    if (card) {
      if (rect(rail).top < 0 || rect(rail).top > innerHeight - 160) rail.scrollIntoView({block:"center",behavior})
      list.scrollTo({top:card.offsetTop - 5,behavior})
    }
  }
  function locate() {
    if (!rail.clientWidth) return
    const overflow = rail.scrollWidth > rail.clientWidth + 1
    tabs.hidden = !overflow
    if (!overflow) return
    const max = rail.scrollWidth - rail.clientWidth
    // Several tabs can share the last snap point when two or three lanes fit.
    const index = requested != null && Math.abs(rail.scrollLeft-Math.min(max,position(requested))) < 2 ? requested :
      rail.scrollLeft >= max-2 ? lanes.length-1 : Math.max(0,Math.round(rail.scrollLeft/position(1)))
    if (index !== selected) {
      lanes[selected]?.tab.removeAttribute("aria-current")
      lanes[index].tab.setAttribute("aria-current","true")
      selected = index
    }
  }
  rail.addEventListener("scroll",locate,{passive:true})
  rail.addEventListener("pointerdown",() => { requested = null })
  window.addEventListener("scroll",cancel,{capture:true,passive:true})
  function measure() {
    if (!rail.clientWidth) return
    locate()
    if (initial != null) {
      if (!tabs.hidden && position(initial)+lanes[initial].lane.clientWidth > rail.clientWidth)
        jump(initial,null,true)
      initial = null
    }
  }
  new ResizeObserver(measure).observe(rail)

  return function update(state) {
    const groups = columns(state)
    const next = new Map(), moves = []
    const scroll = rail.scrollLeft, offsets = lanes.map(({list}) => list.scrollTop)
    const focus = document.activeElement, focused = focus?.closest("article")
    const action = focus?.className
    const showing = rail.clientWidth && !document.hidden && !document.querySelector("dialog[open]")
    cancel()
    for (const [i,group] of groups.entries()) {
      for (const item of group) {
        const old = entries.get(item.key)
        const signature = JSON.stringify([state.runner, item.task || item.report])
        const card = old?.signature === signature ? old.card : draw(item)
        if (card !== old?.card) card.dataset.key = item.key
        next.set(item.key,{ card, signature, i })
        const newRun = !old && entries.size && item.report?.status === "running"
        if (showing && (newRun || old && old.i !== i))
          moves.push({ ...item, i, card, old:old?.card, start:old && rect(old.card) })
      }
    }
    const animate = moves.length && moves.length <= 3 && !reduced() && typeof rail.animate === "function"
    // Only measure the neighboring cards visible in the affected stacks.
    const neighbors = new Map()
    if (animate) for (const i of new Set(moves.flatMap(m => [m.i,entries.get(m.key)?.i]))) {
      if (i == null) continue
      const {list} = lanes[i]
      const top = list.scrollTop, bottom = top + list.clientHeight
      for (const el of list.children) {
        if (el.offsetTop > bottom) break
        if (el.offsetTop + el.offsetHeight >= top && next.get(el.dataset.key)?.card === el)
          neighbors.set(el,el.offsetTop)
      }
    }
    for (const [key,{card}] of entries) if (next.get(key)?.card !== card) card.remove()
    for (const [i,{list, count, tab}] of lanes.entries()) {
      const group = groups[i], size = group.length
      if (count.textContent !== String(size)) {
        count.textContent = size
        tab.lastChild.textContent = size
      }
      let before = list.firstElementChild
      for (const item of group) {
        const card = next.get(item.key).card
        if (card !== before) list.insertBefore(card, before)
        else before = before.nextElementSibling
      }
      if (offsets[i] && list.scrollTop !== offsets[i]) list.scrollTop = offsets[i]
    }
    if (!entries.size || initial != null) initial = [1,2,0,3].find(i => groups[i].length)
    entries = next
    if (rail.scrollLeft !== scroll) rail.scrollLeft = scroll
    measure()
    if (focused && document.activeElement !== focus) {
      const entry = next.get(focused.dataset.key)
      const target = entry && [...entry.card.querySelectorAll("button")].find(b => b.className === action)
      const visibleControl = target || entry?.card.querySelector("button") || rail
      if (entry && !tabs.hidden && !visible(rect(entry.card),rect(rail)))
        lanes[entry.i].tab.focus({preventScroll:true})
      else visibleControl.focus({preventScroll:true})
    }
    if (!moves.length) return

    flights = new AbortController()
    const area = rect(rail)
    for (const [card,y] of neighbors) {
      const dy = y - card.offsetTop
      if (dy) card.animate([{transform:"translateY("+dy+"px)"},{transform:"none"}],{duration:370,easing:ease})
    }
    let offscreen
    for (const move of moves) {
      const {tab, count} = lanes[move.i]
      const end = rect(move.card), toCard = visible(end,area)
      if (!toCard) offscreen ??= move
      if (!animate) continue
      const target = tabs.hidden ? count : tab
      target.animate([{transform:"scale(1)"},{transform:"scale(1.12)"},{transform:"scale(1)"}],{duration:420,easing:ease})
      if (move.start && visible(move.start,area))
        fly(move,move.start,toCard ? end : rect(target),toCard,flights.signal)
      else if (toCard)
        move.card.animate([{transform:"translateY(-14px)",opacity:0},{transform:"none",opacity:1}],{duration:350,easing:ease})
    }
    const move = offscreen || moves[0], name = stages[move.i].name
    announce(moves.length === 1 ? move.title + " → " + name : moves.length + " tasks moved",
      offscreen && (() => { const item = entries.get(move.key); if (item) jump(item.i,item.card) }), name)
  }
}
